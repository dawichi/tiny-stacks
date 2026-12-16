import type { Board, Connection, PlacedService } from './game-state.service';
import {
    AUTOSCALE,
    autoscales,
    CACHE_SIZES,
    CACHE_TTL_MS,
    cacheSizeOf,
    DB_OPERATION_COST,
    getServiceConfig,
    ServiceType,
    serviceCostPerSecond,
} from './service-types.config';
import { MetricsCollector, RunCollector } from './sim-metrics';
import { createRandom } from './sim-random';
import {
    BOT_COLOR,
    type CacheStats,
    type FailureCause,
    REQUEST_METHOD_COLORS,
    RequestMethod,
    type RunReport,
    type RunState,
    type RunSummary,
    type ServiceRuntimeState,
    type SimMetrics,
    type SimOutage,
    type SimRequest,
    type TrafficEntry,
    type TrafficPattern,
} from './sim-types';

// ── Constants ────────────────────────────────────────────────────────

/** Time a packet takes to cross one connection on screen. Cosmetic: it keeps packets readable. */
export const HOP_MS = 250;

/** Network latency accounted per hop (what the metrics see, independent of the animation) */
export const NETWORK_LATENCY_MS = 5;

/**
 * After a run's traffic stops, in-flight client requests, pending retries and queued writes get this long
 * to finish. Client requests still open then count as failures; queued writes count as lost.
 */
export const RUN_DRAIN_MS = 10000;

/** Run length when no Origin defines traffic phases */
const DEFAULT_RUN_MS = 20000;

/** A cache stops waiting for an in-flight fetch after this long and fetches again */
const CACHE_FILL_TIMEOUT_MS = 2000;

/** A Load Balancer stops sending to a target that failed a request for this long, then tries it again */
export const LB_EJECT_MS = 2000;

/** Default wait before the first client retry (doubles for each later retry) */
const DEFAULT_BACKOFF_MS = 250;

/** Processing-time variation is capped at this multiple of the base time */
const MAX_PROCESSING_FACTOR = 4;

/** Gateway rate limit: the burst it absorbs, as a fraction of one second of its limit */
const RATE_LIMIT_BURST = 0.25;

const FAILED_POP_MS = 500;
const RECENT_FAILURE_MS = 1000;
const OVERLOAD_RATIO = 0.8;

/** Sandbox "Spike" button: multiply an Origin's rate for a few seconds */
export const SPIKE_FACTOR = 5;
export const SPIKE_MS = 5000;

/** Traffic used by any Origin without an explicit pattern */
export const DEFAULT_TRAFFIC: TrafficPattern = {
    requestsPerSecond: 10,
    distribution: [
        { method: RequestMethod.GET, resource: 'users', weight: 40, keys: 20 },
        { method: RequestMethod.GET, resource: 'products', weight: 30, keys: 30 },
        { method: RequestMethod.POST, resource: 'users', weight: 15, keys: 20 },
        { method: RequestMethod.DELETE, resource: 'products', weight: 10, keys: 30 },
        { method: RequestMethod.PUT, resource: 'users', weight: 5, keys: 20 },
    ],
};

// ── Render Types ─────────────────────────────────────────────────────

/** A request traveling along a connection, as the board draws it */
export interface Packet {
    id: string;
    connectionId: string;
    progress: number;
    color: string;
    direction: 'forward' | 'response';
    /** Message Queue delivery (drawn differently: nobody is waiting for it) */
    async: boolean;
}

/** A failed request shown as a fading red pop at a service */
export interface FailedPacket {
    id: string;
    serviceId: string;
    remainingMs: number;
}

/** Per-service visual state derived from runtime simulation data */
export interface ServiceVisualState {
    queueRatio: number;
    processingRatio: number;
    isOverloaded: boolean;
    isDown: boolean;
    /** A scripted slowdown is in effect */
    isSlow: boolean;
    queueCount: number;
    processingCount: number;
    queueCapacity: number;
    maxConcurrency: number;
    /** Instances taking requests (1 unless the service autoscales) */
    instances: number;
    /** Autoscaling: instances still warming up */
    warmingInstances: number;
    /** Message Queue only */
    backlogCount?: number;
    backlogCapacity?: number;
    cacheStats?: CacheStats;
}

// ── Internal Types ───────────────────────────────────────────────────

/** Lookups built once per step */
interface StepContext {
    services: Map<string, PlacedService>;
    connections: Map<string, Connection>;
    outgoing: Map<string, Connection[]>;
    /** Forward requests currently traveling towards each service (load balancer input) */
    inTransit: Map<string, number>;
    /** Sources of the connections into each service, built on first use */
    upstream: Map<string, string[]> | null;
}

interface ActiveRun {
    durationMs: number;
    elapsedMs: number;
    outages: SimOutage[];
    collector: RunCollector;
    finished: boolean;
    summary: RunSummary | null;
    report: RunReport | null;
}

/** A client retry waiting for its backoff to pass */
interface PendingRetry {
    at: number;
    originId: string;
    template: SimRequest;
}

function accepts(conn: Connection, req: SimRequest): boolean {
    const methods = conn.filter?.methods ?? [];
    if (methods.length > 0 && !methods.includes(req.method)) return false;
    const resources = conn.filter?.resources ?? [];
    return resources.length === 0 || resources.includes(req.resource);
}

function weightOf(conn: Connection): number {
    return conn.filter?.weight ?? 100;
}

/**
 * The simulation itself: plain TypeScript, no Angular. `TickEngineService` drives it on a timer;
 * tests drive it directly with `step()`.
 *
 * Request lifecycle: an Origin spawns a request, it travels along a connection, waits in the target's
 * queue, is processed, then is forwarded downstream or answered. Answers travel back along the same
 * connections without queueing. Latency counts network hops, queue wait and processing.
 */
export class Simulation {
    private now = 0;
    private requests: SimRequest[] = [];
    private readonly runtime = new Map<string, ServiceRuntimeState>();
    /** Per cache: key -> time stored. Map order is recency order (oldest first) for LRU eviction. */
    private readonly cacheEntries = new Map<string, Map<string, number>>();
    private readonly cacheStats = new Map<string, { hits: number; misses: number }>();
    /** Per cache: keys being fetched from downstream right now, and when the fetch started */
    private readonly cacheFills = new Map<string, Map<string, number>>();
    /** Per Load Balancer: target id -> time until which it is ejected */
    private readonly ejections = new Map<string, Map<string, number>>();
    /** Per Gateway: rate-limit tokens available */
    private readonly rateTokens = new Map<string, number>();
    private readonly spawnAccumulators = new Map<string, number>();
    private readonly spikes = new Map<string, number>();
    private readonly zipfTables = new Map<string, number[]>();
    private pendingRetries: PendingRetry[] = [];
    private traffic: ReadonlyMap<string, TrafficPattern> = new Map();
    private failedPops: FailedPacket[] = [];
    private readonly metricsCollector = new MetricsCollector();
    private run: ActiveRun | null = null;
    private seedValue: number;
    private random: () => number;
    private requestCounter = 0;
    private popCounter = 0;

    constructor(seed = 1) {
        this.seedValue = seed;
        this.random = createRandom(seed);
    }

    // ── Configuration ────────────────────────────────────────────────

    seed(seed: number): void {
        this.seedValue = seed;
        this.random = createRandom(seed);
    }

    setTraffic(traffic: ReadonlyMap<string, TrafficPattern>): void {
        this.traffic = traffic;
    }

    trafficFor(originId: string): TrafficPattern {
        return this.traffic.get(originId) ?? DEFAULT_TRAFFIC;
    }

    /** Temporarily multiply an Origin's rate (free-running mode only) */
    spike(originId: string): void {
        this.spikes.set(originId, this.now + SPIKE_MS);
    }

    /** Forget every request, queue, cache entry and metric. Restarts the random sequence. */
    reset(): void {
        this.now = 0;
        this.requests = [];
        this.runtime.clear();
        this.cacheEntries.clear();
        this.cacheStats.clear();
        this.cacheFills.clear();
        this.ejections.clear();
        this.rateTokens.clear();
        this.spawnAccumulators.clear();
        this.spikes.clear();
        this.pendingRetries = [];
        this.failedPops = [];
        this.metricsCollector.reset();
        this.run = null;
        this.requestCounter = 0;
        this.popCounter = 0;
        this.random = createRandom(this.seedValue);
    }

    /**
     * Start a scripted run from an empty system: Origins follow their traffic phases,
     * outages fire on schedule, and results are measured over the run only.
     */
    startRun(outages: SimOutage[] = []): void {
        this.reset();
        let durationMs = 0;
        for (const pattern of this.traffic.values()) {
            const total = (pattern.phases ?? []).reduce((sum, p) => sum + p.durationMs, 0);
            durationMs = Math.max(durationMs, total);
        }
        this.run = {
            durationMs: durationMs || DEFAULT_RUN_MS,
            elapsedMs: 0,
            outages,
            collector: new RunCollector(),
            finished: false,
            summary: null,
            report: null,
        };
    }

    /** Leave run mode and go back to free-running baseline traffic */
    endRun(): void {
        this.run = null;
    }

    // ── Snapshots ────────────────────────────────────────────────────

    get simTimeMs(): number {
        return this.now;
    }

    metrics(): SimMetrics {
        let client = 0;
        let async = 0;
        for (const req of this.requests) {
            if (req.kind === 'async') async++;
            else if (!req.bot && !req.abandoned) client++;
        }
        return this.metricsCollector.snapshot(client, async);
    }

    packets(): Packet[] {
        const packets: Packet[] = [];
        for (const req of this.requests) {
            if (req.status !== 'traveling' || req.connectionId === null) continue;
            packets.push({
                id: req.id,
                connectionId: req.connectionId,
                progress: Math.min(1, req.travelProgress),
                color: req.bot ? BOT_COLOR : REQUEST_METHOD_COLORS[req.method],
                direction: req.direction,
                async: req.kind === 'async',
            });
        }
        return packets;
    }

    failedPackets(): FailedPacket[] {
        return [...this.failedPops];
    }

    runState(): RunState | null {
        const run = this.run;
        if (!run) return null;
        return {
            durationMs: run.durationMs,
            elapsedMs: run.elapsedMs,
            phaseLabel: this.phaseLabel(run),
            finished: run.finished,
            summary: run.summary,
            report: run.report,
        };
    }

    visuals(services: readonly PlacedService[]): Map<string, ServiceVisualState> {
        const result = new Map<string, ServiceVisualState>();
        for (const svc of services) {
            if (svc.type === ServiceType.ORIGIN) continue;
            const state = this.runtime.get(svc.id);
            if (!state) continue;

            const config = getServiceConfig(svc.type);
            const { workers, queueCapacity } = this.capacityOf(svc, state);
            const queueRatio = queueCapacity > 0 ? state.queue.length / queueCapacity : 0;
            const backlogCapacity = config.backlogSize ?? 0;
            const backlogRatio = backlogCapacity > 0 ? state.backlog.length / backlogCapacity : 0;
            const recentFailure = state.lastFailureAt >= 0 && this.now - state.lastFailureAt < RECENT_FAILURE_MS;

            const visual: ServiceVisualState = {
                queueRatio,
                processingRatio: workers > 0 ? state.processing.length / workers : 0,
                isOverloaded: Math.max(queueRatio, backlogRatio) > OVERLOAD_RATIO || recentFailure,
                isDown: this.isDown(svc.id),
                isSlow: this.slowdownOf(svc.id) > 1,
                queueCount: state.queue.length,
                processingCount: state.processing.length,
                queueCapacity,
                maxConcurrency: workers,
                instances: state.instances,
                warmingInstances: state.warming.length,
            };

            if (svc.type === ServiceType.MESSAGE_QUEUE) {
                visual.backlogCount = state.backlog.length;
                visual.backlogCapacity = backlogCapacity;
            }

            if (svc.type === ServiceType.CACHE) {
                const stats = this.cacheStats.get(svc.id) ?? { hits: 0, misses: 0 };
                visual.cacheStats = {
                    hitCount: stats.hits,
                    missCount: stats.misses,
                    cachedResources: this.freshEntries(svc.id),
                    capacity: CACHE_SIZES[cacheSizeOf(svc.settings)].capacity,
                };
            }

            result.set(svc.id, visual);
        }
        return result;
    }

    // ── Step ─────────────────────────────────────────────────────────

    /** Advance the simulation by `dt` simulated milliseconds */
    step(board: Board, dt: number): void {
        this.now += dt;
        const ctx = this.buildContext(board);
        if (this.run && !this.run.finished) this.run.collector.beginStep(this.run.elapsedMs, this.phaseLabel(this.run));

        this.syncRuntime(ctx);
        this.dropOrphans(ctx);
        this.applyOutages(ctx);
        this.refillRateLimits(ctx, dt);
        this.spawn(ctx, dt);
        this.spawnRetries(ctx);
        this.advanceTravel(dt);
        this.deliverArrivals(ctx);
        this.processServices(ctx, dt);
        this.dispatchBacklogs(ctx);
        this.checkTimeouts();
        this.accrueInfrastructureCost(ctx, dt);
        this.removeFinished();
        this.decayPops(dt);
        this.metricsCollector.prune(this.now);
        this.advanceRun(dt, ctx);
    }

    private buildContext(board: Board): StepContext {
        const services = new Map(board.services.map((s) => [s.id, s]));
        const connections = new Map<string, Connection>();
        const outgoing = new Map<string, Connection[]>();
        for (const conn of board.connections) {
            if (!services.has(conn.source.serviceId) || !services.has(conn.target.serviceId)) continue;
            connections.set(conn.id, conn);
            const list = outgoing.get(conn.source.serviceId);
            if (list) list.push(conn);
            else outgoing.set(conn.source.serviceId, [conn]);
        }

        const inTransit = new Map<string, number>();
        for (const req of this.requests) {
            if (req.status !== 'traveling' || req.direction !== 'forward' || !req.connectionId) continue;
            const target = connections.get(req.connectionId)?.target.serviceId;
            if (target) inTransit.set(target, (inTransit.get(target) ?? 0) + 1);
        }

        return { services, connections, outgoing, inTransit, upstream: null };
    }

    /** Create runtime state for new services and forget removed ones */
    private syncRuntime(ctx: StepContext): void {
        for (const svc of ctx.services.values()) {
            if (this.runtime.has(svc.id)) continue;
            this.runtime.set(svc.id, {
                serviceId: svc.id,
                queue: [],
                processing: [],
                processingProgress: new Map(),
                backlog: [],
                waiting: [],
                consumersBusy: 0,
                lastFailureAt: -1,
                instances: 1,
                warming: [],
                demandMs: 0,
                nextScaleAt: this.now + AUTOSCALE.intervalMs,
                lowSince: -1,
            });
        }
        for (const id of [...this.runtime.keys()]) {
            if (ctx.services.has(id)) continue;
            this.runtime.delete(id);
            this.cacheEntries.delete(id);
            this.cacheStats.delete(id);
            this.cacheFills.delete(id);
            this.ejections.delete(id);
            this.rateTokens.delete(id);
            this.spawnAccumulators.delete(id);
            this.spikes.delete(id);
        }
    }

    /** Requests on deleted connections or at deleted services vanish */
    private dropOrphans(ctx: StepContext): void {
        this.requests = this.requests.filter((req) => {
            if (!ctx.services.has(req.currentServiceId)) return false;
            if (req.status === 'traveling' && (!req.connectionId || !ctx.connections.has(req.connectionId))) {
                return false;
            }
            return true;
        });
    }

    /** A service that is down drops everything it was holding */
    private applyOutages(ctx: StepContext): void {
        if (!this.run || this.run.finished) return;
        for (const svc of ctx.services.values()) {
            if (!this.isDown(svc.id)) continue;
            const state = this.runtime.get(svc.id);
            if (!state || state.queue.length + state.processing.length === 0) continue;
            const stranded = [...state.queue, ...state.processing];
            state.queue = [];
            state.processing = [];
            state.processingProgress.clear();
            for (const req of stranded) this.fail(req, svc.id, true, 'down');
        }
    }

    private refillRateLimits(ctx: StepContext, dt: number): void {
        for (const svc of ctx.services.values()) {
            if (svc.type !== ServiceType.API_GATEWAY) continue;
            const limit = svc.settings?.rateLimit ?? 0;
            if (limit <= 0) {
                this.rateTokens.delete(svc.id);
                continue;
            }
            const burst = Math.max(1, limit * RATE_LIMIT_BURST);
            const tokens = this.rateTokens.get(svc.id) ?? burst;
            this.rateTokens.set(svc.id, Math.min(burst, tokens + (limit * dt) / 1000));
        }
    }

    // ── Spawning ─────────────────────────────────────────────────────

    private spawn(ctx: StepContext, dt: number): void {
        for (const origin of ctx.services.values()) {
            if (origin.type !== ServiceType.ORIGIN) continue;
            const rps = this.currentRps(origin.id);
            if (rps <= 0) {
                this.spawnAccumulators.set(origin.id, 0);
                continue;
            }

            const pattern = this.trafficFor(origin.id);
            const msPerRequest = 1000 / rps;
            let accumulated = (this.spawnAccumulators.get(origin.id) ?? 0) + dt;
            while (accumulated >= msPerRequest) {
                accumulated -= msPerRequest;
                const entry = this.pickFromDistribution(pattern);
                const req = this.createRequest('client', entry.method, entry.resource, origin.id);
                req.key = `${entry.resource}/${this.pickKey(entry)}`;
                req.bot = entry.bot ?? false;
                req.sync = entry.method === RequestMethod.GET || (entry.sync ?? false);
                this.issue(req, origin, ctx);
            }
            this.spawnAccumulators.set(origin.id, accumulated);
        }
    }

    /** Send a client attempt from its Origin */
    private issue(req: SimRequest, origin: PlacedService, ctx: StepContext): void {
        this.requests.push(req);
        const conn = this.pickConnection(origin, ctx.outgoing.get(origin.id) ?? [], req, ctx);
        if (conn) this.send(req, conn, ctx);
        else this.fail(req, origin.id, false, 'noRoute');
    }

    private spawnRetries(ctx: StepContext): void {
        if (this.pendingRetries.length === 0) return;
        const due = this.pendingRetries.filter((r) => r.at <= this.now);
        if (due.length === 0) return;
        this.pendingRetries = this.pendingRetries.filter((r) => r.at > this.now);
        for (const retry of due) {
            const origin = ctx.services.get(retry.originId);
            if (!origin) continue;
            const t = retry.template;
            const req = this.createRequest('client', t.method, t.resource, origin.id);
            req.key = t.key;
            req.bot = t.bot;
            req.sync = t.sync;
            req.logicalId = t.logicalId;
            req.attempt = t.attempt;
            req.priorLatency = t.priorLatency;
            this.issue(req, origin, ctx);
        }
    }

    private currentRps(originId: string): number {
        const pattern = this.trafficFor(originId);
        const run = this.run;
        if (run) {
            if (run.finished || run.elapsedMs >= run.durationMs) return 0;
            if (!pattern.phases?.length) return pattern.requestsPerSecond;
            let start = 0;
            for (const phase of pattern.phases) {
                if (run.elapsedMs < start + phase.durationMs) return phase.requestsPerSecond;
                start += phase.durationMs;
            }
            return 0;
        }
        const spikeEnd = this.spikes.get(originId);
        const factor = spikeEnd !== undefined && spikeEnd > this.now ? SPIKE_FACTOR : 1;
        return pattern.requestsPerSecond * factor;
    }

    private pickFromDistribution(pattern: TrafficPattern): TrafficEntry {
        const total = pattern.distribution.reduce((sum, d) => sum + d.weight, 0);
        let roll = this.random() * total;
        for (const entry of pattern.distribution) {
            roll -= entry.weight;
            if (roll < 0) return entry;
        }
        const fallback = pattern.distribution.at(-1);
        if (!fallback) throw new Error('Traffic pattern distribution must contain at least one entry.');
        return fallback;
    }

    /** Key number (1-based) with Zipf popularity: key k is picked with weight 1 / k^skew */
    private pickKey(entry: TrafficEntry): number {
        const keys = Math.max(1, Math.floor(entry.keys ?? 1));
        if (keys === 1) return 1;
        const skew = Math.max(0, entry.skew ?? 1);
        const tableId = `${keys}|${skew}`;
        let cdf = this.zipfTables.get(tableId);
        if (!cdf) {
            cdf = [];
            let sum = 0;
            for (let k = 1; k <= keys; k++) {
                sum += 1 / k ** skew;
                cdf.push(sum);
            }
            for (let i = 0; i < cdf.length; i++) cdf[i] = (cdf[i] ?? 0) / sum;
            this.zipfTables.set(tableId, cdf);
        }
        const roll = this.random();
        let lo = 0;
        let hi = cdf.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if ((cdf[mid] ?? 1) < roll) lo = mid + 1;
            else hi = mid;
        }
        return lo + 1;
    }

    private createRequest(
        kind: SimRequest['kind'],
        method: RequestMethod,
        resource: string,
        serviceId: string,
    ): SimRequest {
        const id = `req_${this.requestCounter++}`;
        return {
            id,
            kind,
            method,
            resource,
            key: resource,
            bot: false,
            sync: method === RequestMethod.GET,
            logicalId: id,
            attempt: 0,
            priorLatency: 0,
            abandoned: false,
            acceptedAt: 0,
            serviceTime: 0,
            lbRetried: [],
            status: 'traveling',
            direction: 'forward',
            currentServiceId: serviceId,
            originServiceId: serviceId,
            connectionId: null,
            travelProgress: 0,
            totalLatency: 0,
            routeHistory: [],
            cacheMisses: [],
            mqSlot: null,
        };
    }

    // ── Travel ───────────────────────────────────────────────────────

    private advanceTravel(dt: number): void {
        for (const req of this.requests) {
            if (req.status === 'traveling') req.travelProgress += dt / HOP_MS;
        }
    }

    private deliverArrivals(ctx: StepContext): void {
        for (const req of [...this.requests]) {
            if (req.status !== 'traveling' || req.travelProgress < 1 || !req.connectionId) continue;
            const conn = ctx.connections.get(req.connectionId);
            if (!conn) continue;
            req.totalLatency += NETWORK_LATENCY_MS;
            req.connectionId = null;
            req.travelProgress = 0;

            if (req.direction === 'response') {
                // Answers travel against the connection and skip queues
                req.currentServiceId = conn.source.serviceId;
                const missIndex = req.cacheMisses.indexOf(conn.source.serviceId);
                if (missIndex >= 0) {
                    req.cacheMisses.splice(missIndex, 1);
                    this.fillCache(ctx.services.get(conn.source.serviceId), req.key);
                }
                this.continueResponse(req);
                continue;
            }

            const targetId = conn.target.serviceId;
            const target = ctx.services.get(targetId);
            const state = this.runtime.get(targetId);
            if (!target || !state || this.isDown(targetId)) {
                if (!this.retryFromBalancer(req, conn, ctx)) this.fail(req, targetId, true, 'down');
                continue;
            }
            if (target.type === ServiceType.API_GATEWAY && !this.admitAtGateway(req, target)) continue;
            if (target.type === ServiceType.READ_REPLICA && req.method !== RequestMethod.GET) {
                req.currentServiceId = targetId;
                this.fail(req, targetId, false, 'readOnly');
                continue;
            }
            const { workers, queueCapacity } = this.capacityOf(target, state);
            if (state.queue.length + state.processing.length >= queueCapacity + workers) {
                this.fail(req, targetId, true, 'overloaded');
                continue;
            }
            req.status = 'queued';
            req.currentServiceId = targetId;
            state.queue.push(req);
        }
    }

    /**
     * Passive health check: a request a Load Balancer sent to a target that is down is retried once on another
     * target, and the failed target is ejected for a while.
     */
    private retryFromBalancer(req: SimRequest, conn: Connection, ctx: StepContext): boolean {
        const lb = ctx.services.get(conn.source.serviceId);
        if (lb?.type !== ServiceType.LOAD_BALANCER) return false;
        this.ejectionsOf(lb.id).set(conn.target.serviceId, this.now + LB_EJECT_MS);
        this.markFailure(conn.target.serviceId);
        if (req.lbRetried.includes(lb.id)) return false;
        const alternatives = (ctx.outgoing.get(lb.id) ?? []).filter((c) => c.id !== conn.id);
        const next = this.pickConnection(lb, alternatives, req, ctx);
        if (!next) return false;
        req.lbRetried.push(lb.id);
        req.routeHistory.pop();
        req.currentServiceId = lb.id;
        this.send(req, next, ctx);
        return true;
    }

    /** A Gateway blocks bots and enforces its rate limit before a request takes a place in its queue */
    private admitAtGateway(req: SimRequest, gateway: PlacedService): boolean {
        if (req.kind !== 'client') return true;
        if (req.bot) {
            req.status = 'failed';
            req.currentServiceId = gateway.id;
            this.metricsCollector.botsBlocked++;
            if (this.runActive && this.run) this.run.collector.botsBlocked++;
            return false;
        }
        const tokens = this.rateTokens.get(gateway.id);
        if (tokens === undefined) return true;
        if (tokens >= 1) {
            this.rateTokens.set(gateway.id, tokens - 1);
            return true;
        }
        this.metricsCollector.rateLimited++;
        req.currentServiceId = gateway.id;
        this.fail(req, gateway.id, false, 'rateLimited');
        return false;
    }

    // ── Processing ───────────────────────────────────────────────────

    private processServices(ctx: StepContext, dt: number): void {
        for (const svc of ctx.services.values()) {
            if (svc.type === ServiceType.ORIGIN) continue;
            const state = this.runtime.get(svc.id);
            if (!state) continue;
            if (state.instances > 1 || state.warming.length > 0 || autoscales(svc.type, svc.settings)) {
                this.autoscale(svc, state, dt);
            }
            this.startProcessing(svc, state, []);

            if (svc.type === ServiceType.CACHE) this.retryAbandonedWaits(svc, state, ctx);

            if (this.runActive) this.recordLoad(svc, state, dt);

            // Waiting counts as latency (only for requests someone is waiting on)
            for (const req of state.queue) req.totalLatency += dt;
            for (const req of state.waiting) req.totalLatency += dt;
            for (const req of state.backlog) {
                if (req.kind === 'client') req.totalLatency += dt;
            }

            const done: SimRequest[] = [];
            const leftovers: number[] = [];
            for (const req of state.processing) {
                const progress = (state.processingProgress.get(req.id) ?? 0) + dt;
                state.processingProgress.set(req.id, progress);
                req.totalLatency += dt;
                if (progress >= req.serviceTime) {
                    done.push(req);
                    leftovers.push(progress - req.serviceTime);
                }
            }

            for (const req of done) {
                state.processing.splice(state.processing.indexOf(req), 1);
                state.processingProgress.delete(req.id);
                this.complete(svc, req, ctx);
            }

            // Freed slots pick up the next request right away, with the time left in this step
            this.startProcessing(svc, state, leftovers);
        }
    }

    /** Run report: how busy this service is during this step, and how much client time it holds */
    private recordLoad(svc: PlacedService, state: ServiceRuntimeState, dt: number): void {
        const run = this.run;
        if (!run) return;
        const { workers, queueCapacity } = this.capacityOf(svc, state);
        const counts = (req: SimRequest) => req.kind === 'client' && !req.bot && !req.abandoned;
        let held = 0;
        for (const list of [state.queue, state.processing, state.waiting, state.backlog]) {
            for (const req of list) if (counts(req)) held++;
        }
        const slots = queueCapacity + workers;
        const load = slots > 0 ? (state.queue.length + state.processing.length) / slots : 0;
        const trafficOn = run.elapsedMs < run.durationMs;
        run.collector.recordServiceLoad(
            svc.id,
            held * dt,
            load,
            trafficOn ? state.processing.length : 0,
            workers,
            trafficOn ? dt : 0,
            state.instances,
        );
    }

    private startProcessing(svc: PlacedService, state: ServiceRuntimeState, headStart: number[]): void {
        const { workers } = this.capacityOf(svc, state);
        while (state.processing.length < workers && state.queue.length > 0) {
            const req = state.queue.shift();
            if (!req) break;
            const progress = headStart.shift() ?? 0;
            req.status = 'processing';
            req.totalLatency += progress;
            req.serviceTime = this.drawServiceTime(svc);
            state.processing.push(req);
            state.processingProgress.set(req.id, progress);
        }
    }

    /** Workers and queue places, across every instance taking requests */
    private capacityOf(svc: PlacedService, state: ServiceRuntimeState): { workers: number; queueCapacity: number } {
        const config = getServiceConfig(svc.type);
        return { workers: config.maxConcurrency * state.instances, queueCapacity: config.queueSize * state.instances };
    }

    /**
     * Target tracking (see `AUTOSCALE`): warm instances join, demand is measured over each interval,
     * and at the end of it the service asks for more instances or, after a calm spell, drops one.
     * Turning autoscaling off goes back to one instance. Draws no random numbers.
     */
    private autoscale(svc: PlacedService, state: ServiceRuntimeState, dt: number): void {
        if (!autoscales(svc.type, svc.settings)) {
            state.instances = 1;
            state.warming = [];
            state.lowSince = -1;
            return;
        }
        const ready = state.warming.filter((at) => at <= this.now).length;
        if (ready > 0) {
            state.instances += ready;
            state.warming = state.warming.filter((at) => at > this.now);
        }
        state.demandMs += (state.processing.length + state.queue.length) * dt;
        if (this.now < state.nextScaleAt) return;

        const perInstance = getServiceConfig(svc.type).maxConcurrency;
        const demand = state.demandMs / AUTOSCALE.intervalMs;
        const desired = Math.min(
            AUTOSCALE.maxInstances,
            Math.max(1, Math.ceil(demand / (perInstance * AUTOSCALE.targetUtilization))),
        );
        const total = state.instances + state.warming.length;
        if (desired > total) {
            for (let i = total; i < desired; i++) state.warming.push(this.now + AUTOSCALE.warmupMs);
            state.lowSince = -1;
        } else if (desired < state.instances && state.warming.length === 0) {
            if (state.lowSince < 0) state.lowSince = this.now;
            else if (this.now - state.lowSince >= AUTOSCALE.scaleInAfterMs) {
                state.instances--;
                state.lowSince = this.now;
            }
        } else {
            state.lowSince = -1;
        }
        state.demandMs = 0;
        state.nextScaleAt += AUTOSCALE.intervalMs;
    }

    /**
     * Processing time for one request. Variable services draw an Erlang-2 factor (mean 1): most requests
     * take about the base time, a few take much longer, which is what makes P95 differ from the average.
     */
    private drawServiceTime(svc: PlacedService): number {
        const config = getServiceConfig(svc.type);
        let factor = 1;
        if (config.variableProcessing) {
            const u = Math.max(Number.EPSILON, this.random() * this.random());
            factor = Math.min(MAX_PROCESSING_FACTOR, -Math.log(u) / 2);
        }
        return config.baseProcessingTime * factor * this.slowdownOf(svc.id);
    }

    /** A service finished processing a forward request */
    private complete(svc: PlacedService, req: SimRequest, ctx: StepContext): void {
        switch (svc.type) {
            case ServiceType.CACHE:
                this.completeAtCache(svc, req, ctx);
                return;
            case ServiceType.MESSAGE_QUEUE:
                this.completeAtQueue(svc, req);
                return;
            case ServiceType.DATABASE:
                this.recordDatabaseOperation(svc, req, ctx);
                this.forwardOrRespond(svc, req, ctx);
                return;
            default:
                this.forwardOrRespond(svc, req, ctx);
        }
    }

    /**
     * The routing rule shared by every service: no outgoing connections means this service is the
     * end of the line and answers; otherwise the request needs a connection that accepts it.
     */
    private forwardOrRespond(svc: PlacedService, req: SimRequest, ctx: StepContext): void {
        if ((ctx.outgoing.get(svc.id) ?? []).length === 0) {
            this.respond(req);
            return;
        }
        this.forward(svc, req, ctx);
    }

    /** Send downstream; fails when nothing downstream accepts the request */
    private forward(svc: PlacedService, req: SimRequest, ctx: StepContext): boolean {
        const conn = this.pickConnection(svc, ctx.outgoing.get(svc.id) ?? [], req, ctx);
        if (!conn) {
            this.fail(req, svc.id, false, 'noRoute');
            return false;
        }
        this.send(req, conn, ctx);
        return true;
    }

    /**
     * Cache-aside: fresh GET hits answer here; misses and writes need a backing store downstream.
     * Misses store the key when the answer passes back through; writes evict it.
     */
    private completeAtCache(svc: PlacedService, req: SimRequest, ctx: StepContext): void {
        const entries = this.entriesOf(svc.id);
        const stats = this.statsOf(svc.id);

        if (req.method === RequestMethod.GET) {
            const storedAt = entries.get(req.key);
            if (storedAt !== undefined && this.now - storedAt < CACHE_TTL_MS) {
                // Refresh recency for LRU, keep the original store time for TTL
                entries.delete(req.key);
                entries.set(req.key, storedAt);
                stats.hits++;
                this.respond(req);
                return;
            }
            entries.delete(req.key);
            const fills = this.fillsOf(svc.id);
            const fetchStarted = fills.get(req.key);
            if (fetchStarted !== undefined && this.now - fetchStarted < CACHE_FILL_TIMEOUT_MS) {
                // Someone already asked downstream for this key: wait for that answer
                req.status = 'waiting';
                this.runtime.get(svc.id)?.waiting.push(req);
                return;
            }
            stats.misses++;
            if (this.forward(svc, req, ctx)) {
                req.cacheMisses.push(svc.id);
                fills.set(req.key, this.now);
            }
            return;
        }

        entries.delete(req.key);
        this.forward(svc, req, ctx);
    }

    /**
     * Fire-and-forget writes are acknowledged at once and become messages delivered later by the consumers.
     * Anything that needs a real answer (reads, sync writes) fails: a queue can only promise "later".
     */
    private completeAtQueue(svc: PlacedService, req: SimRequest): void {
        const state = this.runtime.get(svc.id);
        if (!state) return;
        const full = state.backlog.length >= (getServiceConfig(svc.type).backlogSize ?? 0);

        if (req.kind === 'async') {
            // A message handed over by an upstream queue: this broker now owns it
            req.mqSlot = null;
            if (full) {
                this.drop(req, svc.id);
                return;
            }
            this.toBacklog(req, svc.id);
            state.backlog.push(req);
            return;
        }

        if (req.sync) {
            this.fail(req, svc.id, false, 'needsAnswer');
            return;
        }
        if (full) {
            this.fail(req, svc.id, false, 'backlogFull');
            return;
        }
        if (req.bot) {
            // Bot writes are acknowledged but not worth tracking
            this.respond(req);
            return;
        }
        const message = this.createRequest('async', req.method, req.resource, svc.id);
        message.key = req.key;
        message.acceptedAt = this.now;
        this.toBacklog(message, svc.id);
        this.requests.push(message);
        state.backlog.push(message);
        this.respond(req);
    }

    private recordDatabaseOperation(db: PlacedService, req: SimRequest, ctx: StepContext): void {
        this.metricsCollector.recordCost(this.now, DB_OPERATION_COST);
        if (this.runActive && this.run) {
            this.run.collector.dbOperations++;
            this.run.collector.cost += DB_OPERATION_COST;
        }
        if (req.method === RequestMethod.GET) return;

        // Invalidate the key in every upstream Cache that can eventually read from this Database.
        const upstream = this.upstreamOf(ctx);
        const visited = new Set<string>();
        const pending = [db.id];
        while (pending.length > 0) {
            const targetId = pending.pop();
            if (!targetId || visited.has(targetId)) continue;
            visited.add(targetId);
            for (const sourceId of upstream.get(targetId) ?? []) {
                if (ctx.services.get(sourceId)?.type === ServiceType.CACHE) {
                    this.cacheEntries.get(sourceId)?.delete(req.key);
                }
                pending.push(sourceId);
            }
        }
    }

    private upstreamOf(ctx: StepContext): Map<string, string[]> {
        if (ctx.upstream) return ctx.upstream;
        const upstream = new Map<string, string[]>();
        for (const conn of ctx.connections.values()) {
            const list = upstream.get(conn.target.serviceId);
            if (list) list.push(conn.source.serviceId);
            else upstream.set(conn.target.serviceId, [conn.source.serviceId]);
        }
        ctx.upstream = upstream;
        return upstream;
    }

    // ── Message Queue Delivery ───────────────────────────────────────

    private dispatchBacklogs(ctx: StepContext): void {
        const busy = new Map<string, number>();
        for (const req of this.requests) {
            if (req.mqSlot) busy.set(req.mqSlot, (busy.get(req.mqSlot) ?? 0) + 1);
        }

        for (const svc of ctx.services.values()) {
            if (svc.type !== ServiceType.MESSAGE_QUEUE || this.isDown(svc.id)) continue;
            const state = this.runtime.get(svc.id);
            const outgoing = ctx.outgoing.get(svc.id) ?? [];
            if (!state || outgoing.length === 0) continue;

            const consumers = getServiceConfig(svc.type).consumerConcurrency ?? 1;
            let inFlight = busy.get(svc.id) ?? 0;
            while (inFlight < consumers && state.backlog.length > 0) {
                const req = state.backlog.shift();
                if (!req) break;
                const conn = this.pickConnection(svc, outgoing, req, ctx);
                if (!conn) {
                    this.fail(req, svc.id, false, 'noRoute');
                    continue;
                }
                req.mqSlot = svc.id;
                inFlight++;
                this.send(req, conn, ctx);
            }
            state.consumersBusy = inFlight;
        }
    }

    private toBacklog(req: SimRequest, queueId: string): void {
        req.status = 'backlogged';
        req.direction = 'forward';
        req.currentServiceId = queueId;
        req.originServiceId = queueId;
        req.connectionId = null;
        req.travelProgress = 0;
        req.routeHistory = [];
        req.cacheMisses = [];
        req.lbRetried = [];
        req.mqSlot = null;
    }

    // ── Routing ──────────────────────────────────────────────────────

    /**
     * Pick an outgoing connection that accepts the request. Load Balancers send to the least busy
     * target they haven't ejected; every other service picks at random, proportionally to connection weights.
     */
    private pickConnection(
        svc: PlacedService,
        outgoing: Connection[],
        req: SimRequest,
        ctx: StepContext,
    ): Connection | null {
        const eligible = outgoing.filter((c) => accepts(c, req));
        if (eligible.length === 0) return null;
        if (svc.type === ServiceType.LOAD_BALANCER) return this.leastLoaded(svc, eligible, ctx);

        const total = eligible.reduce((sum, c) => sum + weightOf(c), 0);
        let roll = this.random() * total;
        for (const conn of eligible) {
            roll -= weightOf(conn);
            if (roll < 0) return conn;
        }
        return eligible.at(-1) ?? null;
    }

    private leastLoaded(lb: PlacedService, eligible: Connection[], ctx: StepContext): Connection | null {
        const ejected = this.ejections.get(lb.id);
        const healthy = eligible.filter((c) => (ejected?.get(c.target.serviceId) ?? 0) <= this.now);
        const candidates = healthy.length > 0 ? healthy : eligible;
        let best: Connection | null = null;
        let bestScore = Number.POSITIVE_INFINITY;
        for (const conn of candidates) {
            const targetId = conn.target.serviceId;
            const target = ctx.services.get(targetId);
            const state = this.runtime.get(targetId);
            if (!target || !state) continue;
            const capacity = Math.max(1, this.capacityOf(target, state).workers);
            const load = state.queue.length + state.processing.length + (ctx.inTransit.get(targetId) ?? 0);
            const score = (load + 1) / (capacity * weightOf(conn));
            if (score < bestScore) {
                bestScore = score;
                best = conn;
            }
        }
        return best;
    }

    private send(req: SimRequest, conn: Connection, ctx: StepContext): void {
        req.status = 'traveling';
        req.direction = 'forward';
        req.connectionId = conn.id;
        req.travelProgress = 0;
        req.routeHistory.push(conn.id);
        const targetId = conn.target.serviceId;
        ctx.inTransit.set(targetId, (ctx.inTransit.get(targetId) ?? 0) + 1);
    }

    // ── Outcomes ─────────────────────────────────────────────────────

    /** The request reached the end of its path: answer it (messages just finish) */
    private respond(req: SimRequest): void {
        req.mqSlot = null;
        if (req.kind === 'async') {
            req.status = 'completed';
            if (this.runActive && this.run) this.run.collector.recordWriteLanded(this.now - req.acceptedAt);
            return;
        }
        req.direction = 'response';
        this.continueResponse(req);
    }

    private continueResponse(req: SimRequest): void {
        const connId = req.routeHistory.pop();
        if (connId === undefined) {
            req.status = 'completed';
            if (req.bot || req.abandoned) return;
            const latency = req.priorLatency + req.totalLatency;
            this.metricsCollector.recordCompletion(this.now, latency);
            if (this.runActive) this.run?.collector.recordCompletion(latency);
            return;
        }
        req.status = 'traveling';
        req.connectionId = connId;
        req.travelProgress = 0;
    }

    /**
     * A request failed at a service. Client failures are what the player is measured on (after retries).
     * Messages are retried from their queue when the failure is transient (`retry`), otherwise lost.
     */
    private fail(req: SimRequest, serviceId: string, retry: boolean, cause: FailureCause): void {
        req.mqSlot = null;
        this.markFailure(serviceId);
        // A failed fetch will never fill these caches: whoever waits on it fetches again
        for (const cacheId of req.cacheMisses) this.cacheFills.get(cacheId)?.delete(req.key);
        req.cacheMisses = [];

        if (req.kind === 'async') {
            const queue = this.runtime.get(req.originServiceId);
            const capacity = queue ? (getServiceConfig(ServiceType.MESSAGE_QUEUE).backlogSize ?? 0) : 0;
            if (retry && queue && queue.backlog.length < capacity) {
                this.toBacklog(req, req.originServiceId);
                queue.backlog.push(req);
                this.metricsCollector.asyncRetries++;
                return;
            }
            this.loseMessage(req);
            return;
        }

        req.status = 'failed';
        if (req.abandoned) return;
        if (!req.bot && this.runActive) this.run?.collector.recordAttemptFailure(serviceId, cause);
        this.attemptFailed(req, req.totalLatency);
    }

    /** A client attempt is over without an answer: retry it after a backoff, or record the failure */
    private attemptFailed(req: SimRequest, spentMs: number): void {
        if (req.bot) return;
        const pattern = this.trafficFor(req.originServiceId);
        const retries = pattern.retries ?? 0;
        const run = this.run;
        const trafficOver = run !== null && (run.finished || run.elapsedMs >= run.durationMs + RUN_DRAIN_MS);
        if (req.attempt < retries && !trafficOver) {
            // Exponential backoff with jitter (0.5x to 1.5x), so rejected clients don't all retry at once
            const backoff = (pattern.backoffMs ?? DEFAULT_BACKOFF_MS) * 2 ** req.attempt * (0.5 + this.random());
            const template = { ...req, attempt: req.attempt + 1, priorLatency: req.priorLatency + spentMs + backoff };
            this.pendingRetries.push({ at: this.now + backoff, originId: req.originServiceId, template });
            return;
        }
        this.metricsCollector.recordFailure(this.now);
        if (this.runActive) this.run?.collector.recordFailure();
    }

    /** Clients give up on attempts that took longer than their timeout; the work keeps going without them */
    private checkTimeouts(): void {
        for (const req of this.requests) {
            if (req.kind !== 'client' || req.abandoned || req.bot) continue;
            if (req.status === 'completed' || req.status === 'failed') continue;
            const timeout = this.trafficFor(req.originServiceId).timeoutMs;
            if (timeout === undefined || req.totalLatency < timeout) continue;
            req.abandoned = true;
            if (this.runActive) this.run?.collector.recordAttemptFailure(req.currentServiceId, 'timeout');
            this.attemptFailed(req, timeout);
        }
    }

    private drop(req: SimRequest, serviceId: string): void {
        this.markFailure(serviceId);
        this.loseMessage(req);
    }

    private loseMessage(req: SimRequest): void {
        this.metricsCollector.asyncDropped++;
        if (this.runActive && this.run) this.run.collector.lostWrites++;
        req.status = 'failed';
    }

    private markFailure(serviceId: string): void {
        const state = this.runtime.get(serviceId);
        if (state) state.lastFailureAt = this.now;
        this.failedPops.push({ id: `fail_${this.popCounter++}`, serviceId, remainingMs: FAILED_POP_MS });
    }

    // ── Bookkeeping ──────────────────────────────────────────────────

    private accrueInfrastructureCost(ctx: StepContext, dt: number): void {
        let perSecond = 0;
        const inRun = this.runActive && this.run !== null && this.run.elapsedMs < this.run.durationMs;
        for (const svc of ctx.services.values()) {
            const state = this.runtime.get(svc.id);
            const instances = state ? state.instances + state.warming.length : 1;
            const svcPerSecond = serviceCostPerSecond(svc.type, svc.settings) * instances;
            perSecond += svcPerSecond;
            if (inRun && svcPerSecond > 0) this.run?.collector.recordServiceCost(svc.id, (svcPerSecond * dt) / 1000);
        }
        const amount = (perSecond * dt) / 1000;
        this.metricsCollector.recordCost(this.now, amount);
        if (inRun && this.run) this.run.collector.cost += amount;
    }

    private removeFinished(): void {
        this.requests = this.requests.filter((r) => r.status !== 'completed' && r.status !== 'failed');
        for (const state of this.runtime.values()) {
            state.queue = state.queue.filter((r) => r.status === 'queued');
            state.processing = state.processing.filter((r) => r.status === 'processing');
            state.backlog = state.backlog.filter((r) => r.status === 'backlogged');
            state.waiting = state.waiting.filter((r) => r.status === 'waiting');
            if (state.processingProgress.size > state.processing.length) {
                const live = new Set(state.processing.map((r) => r.id));
                for (const id of [...state.processingProgress.keys()]) {
                    if (!live.has(id)) state.processingProgress.delete(id);
                }
            }
        }
    }

    private decayPops(dt: number): void {
        if (this.failedPops.length === 0) return;
        this.failedPops = this.failedPops
            .map((pop) => ({ ...pop, remainingMs: pop.remainingMs - dt }))
            .filter((pop) => pop.remainingMs > 0);
    }

    /**
     * Close the run once traffic stopped and everything the player is measured on settled: client requests
     * answered or failed, retries done, queued writes delivered. After the drain window, whatever is left
     * counts against the player.
     */
    private advanceRun(dt: number, ctx: StepContext): void {
        const run = this.run;
        if (!run || run.finished) return;
        run.elapsedMs += dt;
        if (run.elapsedMs < run.durationMs) return;

        const openClients = this.requests.filter((r) => r.kind === 'client' && !r.abandoned && !r.bot);
        const pendingWrites = this.requests.filter((r) => r.kind === 'async');
        const settled = openClients.length === 0 && pendingWrites.length === 0 && this.pendingRetries.length === 0;
        if (!settled && run.elapsedMs < run.durationMs + RUN_DRAIN_MS) return;

        for (const req of openClients) {
            req.status = 'failed';
            run.collector.recordAttemptFailure(req.currentServiceId, 'unfinished');
            run.collector.recordFailure();
            this.metricsCollector.recordFailure(this.now);
        }
        for (let i = 0; i < this.pendingRetries.length; i++) {
            run.collector.recordFailure();
            this.metricsCollector.recordFailure(this.now);
        }
        this.pendingRetries = [];
        for (const req of pendingWrites) {
            req.status = 'failed';
            run.collector.lostWrites++;
        }
        run.finished = true;
        run.summary = run.collector.summarize(run.durationMs);
        run.report = run.collector.report([...ctx.services.keys()]);
        this.removeFinished();
    }

    private get runActive(): boolean {
        return this.run !== null && !this.run.finished;
    }

    private activeOutage(serviceId: string): SimOutage | undefined {
        const run = this.run;
        if (!run || run.finished) return undefined;
        return run.outages.find(
            (o) => o.serviceId === serviceId && run.elapsedMs >= o.atMs && run.elapsedMs < o.atMs + o.durationMs,
        );
    }

    private isDown(serviceId: string): boolean {
        const outage = this.activeOutage(serviceId);
        return outage !== undefined && outage.slowdown === undefined;
    }

    private slowdownOf(serviceId: string): number {
        return this.activeOutage(serviceId)?.slowdown ?? 1;
    }

    private phaseLabel(run: ActiveRun): string {
        if (run.finished) return 'Done';
        if (run.elapsedMs >= run.durationMs) return 'Draining';
        for (const pattern of this.traffic.values()) {
            let start = 0;
            for (const phase of pattern.phases ?? []) {
                if (run.elapsedMs < start + phase.durationMs) return phase.label;
                start += phase.durationMs;
            }
        }
        return 'Live traffic';
    }

    /** An answer for a missed key passed back through the cache: store it (evicting LRU) and answer everyone waiting */
    private fillCache(cache: PlacedService | undefined, key: string): void {
        if (!cache) return;
        const state = this.runtime.get(cache.id);
        if (!state) return;
        const entries = this.entriesOf(cache.id);
        const capacity = CACHE_SIZES[cacheSizeOf(cache.settings)].capacity;
        entries.delete(key);
        while (entries.size >= capacity) {
            const oldest = entries.keys().next().value;
            if (oldest === undefined) break;
            entries.delete(oldest);
        }
        entries.set(key, this.now);
        this.cacheFills.get(cache.id)?.delete(key);
        const stats = this.statsOf(cache.id);
        for (const waiter of state.waiting) {
            if (waiter.status !== 'waiting' || waiter.key !== key) continue;
            stats.hits++;
            this.respond(waiter);
        }
        state.waiting = state.waiting.filter((r) => r.status === 'waiting');
    }

    /** Reads waiting on a fetch that failed or timed out go fetch for themselves */
    private retryAbandonedWaits(svc: PlacedService, state: ServiceRuntimeState, ctx: StepContext): void {
        if (state.waiting.length === 0) return;
        const fills = this.fillsOf(svc.id);
        const abandoned = state.waiting.filter((req) => {
            const started = fills.get(req.key);
            return started === undefined || this.now - started >= CACHE_FILL_TIMEOUT_MS;
        });
        if (abandoned.length === 0) return;
        state.waiting = state.waiting.filter((req) => !abandoned.includes(req));
        for (const req of abandoned) {
            if (fills.has(req.key) && this.now - (fills.get(req.key) ?? 0) >= CACHE_FILL_TIMEOUT_MS) {
                fills.delete(req.key);
            }
            this.completeAtCache(svc, req, ctx);
        }
    }

    private ejectionsOf(lbId: string): Map<string, number> {
        let ejections = this.ejections.get(lbId);
        if (!ejections) {
            ejections = new Map();
            this.ejections.set(lbId, ejections);
        }
        return ejections;
    }

    private fillsOf(cacheId: string): Map<string, number> {
        let fills = this.cacheFills.get(cacheId);
        if (!fills) {
            fills = new Map();
            this.cacheFills.set(cacheId, fills);
        }
        return fills;
    }

    private entriesOf(cacheId: string): Map<string, number> {
        let entries = this.cacheEntries.get(cacheId);
        if (!entries) {
            entries = new Map();
            this.cacheEntries.set(cacheId, entries);
        }
        return entries;
    }

    private statsOf(cacheId: string): { hits: number; misses: number } {
        let stats = this.cacheStats.get(cacheId);
        if (!stats) {
            stats = { hits: 0, misses: 0 };
            this.cacheStats.set(cacheId, stats);
        }
        return stats;
    }

    private freshEntries(cacheId: string): number {
        let count = 0;
        for (const storedAt of this.cacheEntries.get(cacheId)?.values() ?? []) {
            if (this.now - storedAt < CACHE_TTL_MS) count++;
        }
        return count;
    }
}
