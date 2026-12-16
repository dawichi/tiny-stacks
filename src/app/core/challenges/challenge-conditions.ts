import type { ServiceType } from '../game/service-types.config';
import { RequestMethod, type TrafficPhase, WRITE_METHODS } from '../game/sim-types';
import type {
    ConditionOperator,
    MetricCondition,
    Requirement,
    RunMetric,
    StarTier,
    TopologyCondition,
} from './challenge.model';

/**
 * Builders for challenge definitions. They only return plain objects,
 * so definitions stay JSON-serializable data.
 */

/** At least one path following these service types, hop by hop */
export function path(...types: ServiceType[]): TopologyCondition {
    return { metric: 'pathExists', operator: '>=', value: 1, path: types };
}

/** At least `count` distinct paths (e.g. both outputs of a Load Balancer in use) */
export function paths(count: number, ...types: ServiceType[]): TopologyCondition {
    return { metric: 'pathExists', operator: '>=', value: count, path: types };
}

/** No path following these service types */
export function noPath(...types: ServiceType[]): TopologyCondition {
    return { metric: 'pathNotExists', operator: '>=', value: 1, path: types };
}

/** A direct connection `from → to` whose route rule allows exactly `methods` */
export function filtered(from: ServiceType, to: ServiceType, methods: readonly RequestMethod[]): TopologyCondition {
    return { metric: 'filteredPathExists', operator: '>=', value: 1, path: [from, to], requiredMethods: [...methods] };
}

/** Every connection leaving a `from` service goes to a `to` service, and there is at least one */
export function onlyInto(from: ServiceType, to: ServiceType): TopologyCondition {
    return { metric: 'allEdgesTo', operator: '>=', value: 1, path: [from, to] };
}

/** Writes to each of these resources can only ever land in one Database (path is unused) */
export function partitioned(...resources: string[]): TopologyCondition {
    return { metric: 'writesPartitioned', operator: '>=', value: 1, path: [], resources };
}

/** A threshold on a deploy run metric */
export function metric(name: RunMetric, operator: ConditionOperator, value: number): MetricCondition {
    return { metric: name, operator, value };
}

/** A hard requirement on the board shape */
export function requireTopology(label: string, condition: TopologyCondition): Requirement {
    return { kind: 'topology', label, condition };
}

/** A hard requirement on the deploy results */
export function requireMetric(label: string, condition: MetricCondition): Requirement {
    return { kind: 'metric', label, condition };
}

export const READS: readonly RequestMethod[] = [RequestMethod.GET];
export const WRITES: readonly RequestMethod[] = WRITE_METHODS;

/** Shorthand for a traffic phase */
export function phase(label: string, seconds: number, requestsPerSecond: number): TrafficPhase {
    return { label, durationMs: seconds * 1000, requestsPerSecond };
}

// ── Star rules (identical in every level) ────────────────────────────

/** ★1: the system mostly works */
export const WORKS_ERROR_RATE = 5;
/** ★2 and ★3: almost nothing fails */
export const SLO_ERROR_RATE = 1;

/** The three star tiers of a level. Their meaning never changes; only the SLO and budget values do. */
export function starTiers(sloP95Ms: number, budget: number): [StarTier, StarTier, StarTier] {
    const works = metric('errorRate', '<', WORKS_ERROR_RATE);
    const reliable = metric('errorRate', '<', SLO_ERROR_RATE);
    const fast = metric('p95Latency', '<', sloP95Ms);
    return [
        { label: 'It works', description: `Fewer than ${WORKS_ERROR_RATE}% of requests fail`, thresholds: [works] },
        {
            label: 'Meets the SLO',
            description: `Fewer than ${SLO_ERROR_RATE}% fail and P95 stays under ${sloP95Ms} ms`,
            thresholds: [reliable, fast],
        },
        {
            label: 'Within budget',
            description: `Meets the SLO for $${budget} or less`,
            thresholds: [reliable, fast, metric('cost', '<=', budget)],
        },
    ];
}
