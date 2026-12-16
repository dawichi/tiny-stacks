import type { ServiceSettings, ServiceType } from '../game/service-types.config';
import type { ConnectionFilter, RequestMethod, RunSummary, TrafficPattern } from '../game/sim-types';

// ── Concepts ─────────────────────────────────────────────────────────

/**
 * What a level teaches. Each level introduces at most one concept and may only rely on concepts
 * introduced earlier (checked by the balance harness).
 */
export type Concept =
    | 'cache'
    | 'cache-sizing'
    | 'scale-out'
    | 'load-balancing'
    | 'async-writes'
    | 'gateway-auth'
    | 'path-rules'
    | 'rate-limiting'
    | 'read-replicas'
    | 'sharding'
    | 'autoscaling';

// ── Conditions ───────────────────────────────────────────────────────

export type ConditionOperator = '>=' | '<=' | '<' | '>' | '==';

/** Topology checks, evaluated on the board as the player builds it */
export type TopologyMetric = 'pathExists' | 'pathNotExists' | 'filteredPathExists' | 'allEdgesTo' | 'writesPartitioned';

/** Outcome checks, evaluated on the results of a deploy run */
export type RunMetric = keyof Pick<
    RunSummary,
    'errorRate' | 'avgLatency' | 'p95Latency' | 'throughput' | 'cost' | 'dbOperations' | 'lostWrites' | 'writeLagP95'
>;

/** A topology condition: purely declarative, JSON-serializable */
export interface TopologyCondition {
    metric: TopologyMetric;
    operator: ConditionOperator;
    value: number;
    /** Ordered service type chain, hop by hop. For 'allEdgesTo': [from, to]. */
    path: ServiceType[];
    /** For 'filteredPathExists': the hop's route rule must allow EXACTLY these methods */
    requiredMethods?: RequestMethod[];
    /** For 'writesPartitioned': the resource families whose writes must each land in one Database */
    resources?: string[];
}

/** A threshold on a deploy run metric */
export interface MetricCondition {
    metric: RunMetric;
    operator: ConditionOperator;
    value: number;
}

/**
 * A hard rule of the level. Failing any requirement scores zero stars, whatever the metrics.
 * Levels only declare one when the rule itself is the lesson.
 */
export type Requirement =
    | { kind: 'topology'; label: string; condition: TopologyCondition }
    | { kind: 'metric'; label: string; condition: MetricCondition };

/** P95 targets come from a small fixed set so levels stay comparable. 1500 is for levels where clients retry. */
export type SloMs = 500 | 800 | 1000 | 1500;

export const SLO_VALUES: readonly SloMs[] = [500, 800, 1000, 1500];

/** A star tier, derived from the level's SLO and budget (see `starTiers`) */
export interface StarTier {
    label: string;
    description: string;
    thresholds: MetricCondition[];
}

// ── Challenge Layout Types ───────────────────────────────────────────

/** A service pre-placed on the board (serializable, no runtime ID). Pre-placed services are locked. */
export interface ChallengeService {
    type: ServiceType;
    gridX: number;
    gridY: number;
    settings?: ServiceSettings;
}

/** A pre-placed connection (references services by array index). Always editable. */
export interface ChallengeConnection {
    sourceIndex: number;
    sourcePortIndex: number;
    targetIndex: number;
    targetPortIndex: number;
    filter?: ConnectionFilter;
}

/** Per-origin traffic configuration (references service by array index) */
export interface ChallengeTraffic {
    originIndex: number;
    pattern: TrafficPattern;
}

/** A scripted incident during the deploy run (references service by array index) */
export interface ChallengeOutage {
    serviceIndex: number;
    atMs: number;
    durationMs: number;
    /** Omitted: the service is down. A number: it processes this many times slower. */
    slowdown?: number;
}

// ── Challenge Definition ─────────────────────────────────────────────

/** Full challenge definition: pure data, JSON-serializable */
export interface ChallengeDefinition {
    id: string;
    name: string;
    /** 1-based chapter number (see `CHAPTERS`) */
    chapter: number;
    description: string;
    briefing: string;
    /** New concept this level introduces (at most one) */
    teaches: Concept[];
    /** Earlier concepts the intended solution relies on */
    uses: Concept[];
    services: ChallengeService[];
    connections: ChallengeConnection[];
    /** `requestsPerSecond` drives the build phase; `phases` script the deploy run */
    traffic: ChallengeTraffic[];
    outages?: ChallengeOutage[];
    /** Service types the player can place */
    palette: ServiceType[];
    /** Optional caps per type, only in the level that introduces a service */
    limits?: Partial<Record<ServiceType, number>>;
    requirements: Requirement[];
    /** ★2 needs P95 below this */
    sloP95Ms: SloMs;
    /** ★3 needs the run to cost no more than this */
    budget: number;
}

export interface Chapter {
    number: number;
    name: string;
}

// ── Results ──────────────────────────────────────────────────────────

export interface ThresholdResult {
    condition: MetricCondition;
    actual: number;
    passed: boolean;
}

export interface RequirementResult {
    label: string;
    passed: boolean;
    /** Measured value for metric requirements */
    actual?: number;
}

export interface TierResult {
    label: string;
    thresholds: ThresholdResult[];
    earned: boolean;
}

/** Outcome of one deploy run */
export interface DeployResult {
    summary: RunSummary;
    stars: number;
    requirements: RequirementResult[];
    requirementsPassed: boolean;
    tiers: TierResult[];
}

// ── Player Progress ──────────────────────────────────────────────────

/**
 * Persisted player progress per challenge. The `best*` fields all describe one run, the personal
 * best: the run with the most stars, then the lowest cost, then the lowest P95 (see `isBetterRun`).
 */
export interface ChallengeProgressEntry {
    starsEarned: number; // 0-3
    /** P95 latency (ms) of the personal-best run */
    bestP95?: number;
    /** Error rate (%) of the personal-best run */
    bestErrorRate?: number;
    /** Cost of the personal-best run */
    bestCost?: number;
    /** The personal-best board, packed with `encodeBoard` */
    bestBoard?: string;
}

export type ChallengeProgress = Record<string, ChallengeProgressEntry>;
