/**
 * HTTP request methods
 */
export enum RequestMethod {
    GET = 'GET',
    POST = 'POST',
    PUT = 'PUT',
    DELETE = 'DELETE',
}

export const ALL_METHODS: readonly RequestMethod[] = [
    RequestMethod.GET,
    RequestMethod.POST,
    RequestMethod.PUT,
    RequestMethod.DELETE,
];

export const WRITE_METHODS: readonly RequestMethod[] = [RequestMethod.POST, RequestMethod.PUT, RequestMethod.DELETE];

export function isWrite(method: RequestMethod): boolean {
    return method !== RequestMethod.GET;
}

/**
 * Colors associated with each request method (for packet rendering)
 */
export const REQUEST_METHOD_COLORS: Record<RequestMethod, string> = {
    [RequestMethod.GET]: '#87CEEB',
    [RequestMethod.POST]: '#A8E6CF',
    [RequestMethod.PUT]: '#FFE5A0',
    [RequestMethod.DELETE]: '#FFCBA4',
};

/** Bot requests are drawn in this color whatever their method */
export const BOT_COLOR = '#94a3b8';

/**
 * A simulated request flowing through the service graph.
 *
 * `client` requests come from an Origin and are what the player is measured on.
 * `async` requests are Message Queue deliveries: the producer was already acknowledged,
 * so they never count as client completions or failures.
 */
export interface SimRequest {
    id: string;
    kind: 'client' | 'async';
    method: RequestMethod;
    /** Resource family, e.g. `products`: what path route rules match */
    resource: string;
    /** Concrete key, e.g. `products/17`: what a Cache stores */
    key: string;
    /** Unauthenticated scraper traffic: a Gateway blocks it, and it never counts toward the player's metrics */
    bot: boolean;
    /** Needs a real answer: a Message Queue can't accept it (every GET, plus writes marked `sync`) */
    sync: boolean;
    /** Logical client request this attempt belongs to (retries share it) */
    logicalId: string;
    /** 0 for the first attempt, 1 for the first retry, ... */
    attempt: number;
    /** Latency the client already spent on earlier attempts and backoff (ms) */
    priorLatency: number;
    /** The client gave up on this attempt (timeout): it keeps using capacity but its outcome no longer counts */
    abandoned: boolean;
    /** Message Queue only: sim time the write was acknowledged (for write lag) */
    acceptedAt: number;
    /** Processing time drawn for the current service (ms) */
    serviceTime: number;
    /** Load Balancers that already retried this request on another target */
    lbRetried: string[];
    status: 'traveling' | 'queued' | 'processing' | 'backlogged' | 'waiting' | 'completed' | 'failed';
    direction: 'forward' | 'response';
    currentServiceId: string;
    originServiceId: string;
    connectionId: string | null;
    travelProgress: number;
    /** Accounted latency: network per hop + queue wait + processing (ms) */
    totalLatency: number;
    /** Connections traversed forward, popped while the response travels back */
    routeHistory: string[];
    /** Caches that missed for this GET: they store the resource when the response passes back */
    cacheMisses: string[];
    /** Message Queue whose consumer slot this request holds while being delivered */
    mqSlot: string | null;
}

/**
 * One step of a scripted traffic timeline
 */
export interface TrafficPhase {
    /** Shown in the HUD while the phase runs, e.g. "Spike" */
    label: string;
    durationMs: number;
    requestsPerSecond: number;
}

/**
 * Traffic pattern configuration for an Origin service.
 * `requestsPerSecond` is the baseline used while building; `phases` (optional) script a deploy run.
 */
export interface TrafficPattern {
    requestsPerSecond: number;
    distribution: TrafficEntry[];
    phases?: TrafficPhase[];
    /** Client gives up on an attempt after this much accounted latency (ms). Omitted: never. */
    timeoutMs?: number;
    /** Attempts after the first one, made when an attempt fails or times out. Default 0. */
    retries?: number;
    /** Wait before retry n is about `backoffMs * 2^(n-1)` (ms), with 0.5x to 1.5x jitter. Default 250. */
    backoffMs?: number;
}

/**
 * One kind of request an Origin sends.
 * `keys` distinct keys are picked with Zipf popularity (`skew` 0 = uniform, about 1 = a few very popular keys).
 */
export interface TrafficEntry {
    method: RequestMethod;
    resource: string;
    weight: number;
    /** Distinct keys of this resource. Default 1. */
    keys?: number;
    /** Zipf exponent for key popularity. Default 1. */
    skew?: number;
    /** Scraper traffic (see `SimRequest.bot`) */
    bot?: boolean;
    /** A write that needs a confirmed result, e.g. a payment: a Message Queue can't accept it */
    sync?: boolean;
}

/**
 * A scripted incident during a deploy run
 */
export interface SimOutage {
    serviceId: string;
    atMs: number;
    durationMs: number;
    /** Omitted: the service is down. A number: the service stays up but processes this many times slower. */
    slowdown?: number;
}

/**
 * Runtime state for a single service during simulation
 */
export interface ServiceRuntimeState {
    serviceId: string;
    queue: SimRequest[];
    processing: SimRequest[];
    processingProgress: Map<string, number>;
    /** Message Queue only: accepted messages waiting for a consumer */
    backlog: SimRequest[];
    /** Cache only: reads waiting for a fetch of the same resource that is already in flight */
    waiting: SimRequest[];
    /** Message Queue only: deliveries currently in flight downstream */
    consumersBusy: number;
    /** Sim time of the last failure at this service (for the overload pulse) */
    lastFailureAt: number;
    /** Instances taking requests (1 unless the service autoscales) */
    instances: number;
    /** Autoscaling: sim times at which instances still warming up start taking requests */
    warming: number[];
    /** Autoscaling: demand (busy workers plus queued requests) summed over the current interval, in worker-ms */
    demandMs: number;
    /** Autoscaling: sim time of the next scaling decision */
    nextScaleAt: number;
    /** Autoscaling: since when demand has fit in one fewer instance, or -1 */
    lowSince: number;
}

/**
 * Per-connection routing filter
 */
export interface ConnectionFilter {
    methods: RequestMethod[]; // empty = all methods allowed
    weight: number; // 1-100, default 100
    /** Path rule: resource families allowed on this connection. Empty or omitted = all. */
    resources?: string[];
}

/**
 * Cache performance statistics for a single Cache service
 */
export interface CacheStats {
    hitCount: number;
    missCount: number;
    /** Fresh keys currently stored */
    cachedResources: number;
    /** Keys this Cache can hold (its size) */
    capacity: number;
}

/**
 * Global simulation metrics (live, windowed)
 */
export interface SimMetrics {
    totalCompleted: number;
    totalFailed: number;
    activeRequests: number;
    /** Mean latency of the last completions (ms) */
    avgLatency: number;
    /** 95th percentile latency of the last completions (ms) */
    p95Latency: number;
    /** Completions per second over the last few seconds */
    throughput: number;
    /** Failed / finished requests over the last few seconds (%) */
    errorRate: number;
    /** Spend per second over the last few seconds */
    costPerSecond: number;
    /** Message Queue messages waiting or in flight */
    asyncPending: number;
    /** Message Queue deliveries that failed and were retried */
    asyncRetries: number;
    /** Messages lost because a queue's backlog was full */
    asyncDropped: number;
    /** Bot requests a Gateway blocked */
    botsBlocked: number;
    /** Requests a Gateway rejected because of its rate limit */
    rateLimited: number;
}

/**
 * Results of a scripted deploy run, measured over the run only
 */
export interface RunSummary {
    durationMs: number;
    completed: number;
    failed: number;
    /** % of client requests that failed */
    errorRate: number;
    avgLatency: number;
    p95Latency: number;
    /** Completions per second */
    throughput: number;
    /** Total spend over the run (infrastructure + database operations) */
    cost: number;
    /** Requests the Database(s) processed */
    dbOperations: number;
    /** Acknowledged writes that never reached the end of their path: dropped, or still queued when the run ended */
    lostWrites: number;
    /** 95th percentile time from a queue acknowledging a write to the write landing (ms) */
    writeLagP95: number;
    /** Bot requests a Gateway blocked */
    botsBlocked: number;
}

/**
 * Why a client attempt failed at a service:
 * - `overloaded`: its queue was full
 * - `down`: it was down (scripted outage)
 * - `noRoute`: no outgoing connection accepted the request
 * - `rateLimited`: a Gateway's rate limit rejected it
 * - `needsAnswer`: a Message Queue can't answer reads or sync writes
 * - `backlogFull`: a Message Queue's backlog was full
 * - `timeout`: the client gave up while the request was here
 * - `unfinished`: still here when the run's drain window closed
 */
export type FailureCause =
    | 'overloaded'
    | 'down'
    | 'noRoute'
    | 'rateLimited'
    | 'needsAnswer'
    | 'readOnly'
    | 'backlogFull'
    | 'timeout'
    | 'unfinished';

/** One second of a deploy run */
export interface RunTimelinePoint {
    /** Start of this second, from the start of the run (ms) */
    atMs: number;
    /** Client requests answered during this second */
    completed: number;
    /** Client requests that failed for good during this second (after retries) */
    failed: number;
    /** P95 latency of this second's answers (ms), 0 when there were none */
    p95Latency: number;
    /** Traffic phase at the start of this second ("Draining" once traffic stopped) */
    phase: string;
}

/** What one service did during a deploy run */
export interface ServiceRunStats {
    serviceId: string;
    /** Client attempts that failed here, by cause (first attempts and retries alike) */
    failures: Partial<Record<FailureCause, number>>;
    /** Time client requests spent here, queued, processing or waiting, summed over requests (ms) */
    requestTimeMs: number;
    /** Highest share of its queue and workers in use at once (0 to 1) */
    peakLoad: number;
    /** Average share of its workers busy while traffic ran (0 to 1) */
    utilization: number;
    /** Running cost while traffic ran, every instance included (Database operations are not in it) */
    cost: number;
    /** Most instances taking requests at once (above 1 only when the service autoscales) */
    peakInstances: number;
}

/** Details of a finished deploy run, for the results report. Scoring only uses `RunSummary`. */
export interface RunReport {
    timeline: RunTimelinePoint[];
    services: ServiceRunStats[];
}

/**
 * Progress of a scripted deploy run
 */
export interface RunState {
    durationMs: number;
    elapsedMs: number;
    phaseLabel: string;
    /** True after traffic stopped and in-flight requests drained (or timed out) */
    finished: boolean;
    summary: RunSummary | null;
    report: RunReport | null;
}
