import { type Board, createConnectionId, createServiceId } from '../game/game-state.service';
import { ServiceType } from '../game/service-types.config';
import {
    type RequestMethod,
    type RunSummary,
    type SimOutage,
    type TrafficPattern,
    WRITE_METHODS,
} from '../game/sim-types';
import type {
    ChallengeDefinition,
    ConditionOperator,
    DeployResult,
    MetricCondition,
    RequirementResult,
    TopologyCondition,
} from './challenge.model';
import { starTiers } from './challenge-conditions';

/**
 * Pure challenge rules: building a level's board, checking topology, scoring a deploy run.
 * No Angular here, so the same code runs in the game and in fixture tests.
 */

/** A challenge's board with runtime ids, plus the lookups needed to run it */
export interface ChallengeSetup {
    board: Board;
    /** Runtime id of each pre-placed service, by definition index */
    serviceIds: string[];
    traffic: Map<string, TrafficPattern>;
    outages: SimOutage[];
}

export function buildChallengeSetup(def: ChallengeDefinition): ChallengeSetup {
    const serviceIds = def.services.map(() => createServiceId());
    const getServiceId = (index: number, relation: string): string => {
        const serviceId = serviceIds[index];
        if (serviceId === undefined) {
            throw new RangeError(`Invalid challenge definition: ${relation} references service index ${index}.`);
        }
        return serviceId;
    };
    const services = def.services.map((svc, i) => ({
        id: getServiceId(i, 'service'),
        type: svc.type,
        gridX: svc.gridX,
        gridY: svc.gridY,
        ...(svc.settings ? { settings: { ...svc.settings } } : {}),
    }));
    const connections = def.connections.map((conn) => ({
        id: createConnectionId(),
        source: { serviceId: getServiceId(conn.sourceIndex, 'connection source'), portIndex: conn.sourcePortIndex },
        target: { serviceId: getServiceId(conn.targetIndex, 'connection target'), portIndex: conn.targetPortIndex },
        ...(conn.filter
            ? {
                  filter: {
                      ...conn.filter,
                      methods: [...conn.filter.methods],
                      ...(conn.filter.resources ? { resources: [...conn.filter.resources] } : {}),
                  },
              }
            : {}),
    }));
    const traffic = new Map(def.traffic.map((t) => [getServiceId(t.originIndex, 'traffic origin'), t.pattern]));
    const outages = (def.outages ?? []).map((o) => ({
        serviceId: getServiceId(o.serviceIndex, 'outage'),
        atMs: o.atMs,
        durationMs: o.durationMs,
        ...(o.slowdown !== undefined ? { slowdown: o.slowdown } : {}),
    }));
    return { board: { services, connections }, serviceIds, traffic, outages };
}

/** Levels that teach or use autoscaling let REST Services autoscale; others do not */
export function offersAutoscale(def: ChallengeDefinition): boolean {
    return def.teaches.includes('autoscaling') || def.uses.includes('autoscaling');
}

// ── Topology ─────────────────────────────────────────────────────────

/**
 * Counts distinct paths matching the ordered service-type sequence.
 * Returns >= 1 if any path exists, >= 2 for two distinct paths, etc.
 */
export function countPaths(board: Board, path: ServiceType[]): number {
    if (path.length < 2) return 1;
    const byId = new Map(board.services.map((s) => [s.id, s]));

    const countFrom = (serviceId: string, index: number): number => {
        if (index >= path.length) return 1;
        const expectedType = path[index];
        if (expectedType === undefined) return 0;
        let sum = 0;
        for (const conn of board.connections) {
            if (conn.source.serviceId !== serviceId) continue;
            const target = byId.get(conn.target.serviceId);
            if (target?.type === expectedType) sum += countFrom(target.id, index + 1);
        }
        return sum;
    };

    return board.services.filter((s) => s.type === path[0]).reduce((sum, s) => sum + countFrom(s.id, 1), 0);
}

/** A direct `path[0] → path[1]` connection whose route rule allows exactly `methods` */
export function hasFilteredHop(board: Board, path: ServiceType[], methods: RequestMethod[]): boolean {
    const [sourceType, targetType] = path;
    if (sourceType === undefined || targetType === undefined) return false;
    const byId = new Map(board.services.map((s) => [s.id, s]));
    const required = [...methods].sort();
    return board.connections.some((conn) => {
        if (byId.get(conn.source.serviceId)?.type !== sourceType) return false;
        if (byId.get(conn.target.serviceId)?.type !== targetType) return false;
        const actual = [...(conn.filter?.methods ?? [])].sort();
        return actual.length === required.length && actual.every((m, i) => m === required[i]);
    });
}

/** Every connection out of a `path[0]` service ends at a `path[1]` service, and at least one exists */
export function allEdgesTo(board: Board, path: ServiceType[]): boolean {
    const [sourceType, targetType] = path;
    if (sourceType === undefined || targetType === undefined) return false;
    const byId = new Map(board.services.map((s) => [s.id, s]));
    const edges = board.connections.filter((c) => byId.get(c.source.serviceId)?.type === sourceType);
    return edges.length > 0 && edges.every((c) => byId.get(c.target.serviceId)?.type === targetType);
}

/**
 * Every write to each resource can land in at most one Database: following the connections that
 * accept a write to that resource, from every Origin, reaches one Database or none. Path and method
 * rules decide which connections a write can take; a Read Replica stops it (it fails there).
 */
export function writesPartitioned(board: Board, resources: readonly string[]): boolean {
    const byId = new Map(board.services.map((s) => [s.id, s]));
    const writeAccepted = (conn: Board['connections'][number], method: RequestMethod, resource: string) => {
        const methods = conn.filter?.methods ?? [];
        const families = conn.filter?.resources ?? [];
        return (
            (methods.length === 0 || methods.includes(method)) && (families.length === 0 || families.includes(resource))
        );
    };
    return resources.every((resource) => {
        const databases = new Set<string>();
        for (const method of WRITE_METHODS) {
            const seen = new Set<string>();
            const pending = board.services.filter((s) => s.type === ServiceType.ORIGIN).map((s) => s.id);
            while (pending.length > 0) {
                const id = pending.pop();
                if (id === undefined || seen.has(id)) continue;
                seen.add(id);
                const type = byId.get(id)?.type;
                if (type === ServiceType.DATABASE) databases.add(id);
                if (type === ServiceType.READ_REPLICA) continue;
                for (const conn of board.connections) {
                    if (conn.source.serviceId === id && writeAccepted(conn, method, resource)) {
                        pending.push(conn.target.serviceId);
                    }
                }
            }
        }
        return databases.size <= 1;
    });
}

export function compare(value: number, operator: ConditionOperator, target: number): boolean {
    switch (operator) {
        case '>=':
            return value >= target;
        case '<=':
            return value <= target;
        case '>':
            return value > target;
        case '<':
            return value < target;
        case '==':
            return value === target;
        default:
            return false;
    }
}

export function topologyPasses(board: Board, cond: TopologyCondition): boolean {
    switch (cond.metric) {
        case 'pathExists':
            return compare(countPaths(board, cond.path), cond.operator, cond.value);
        case 'pathNotExists':
            return countPaths(board, cond.path) === 0;
        case 'filteredPathExists':
            return hasFilteredHop(board, cond.path, cond.requiredMethods ?? []);
        case 'allEdgesTo':
            return allEdgesTo(board, cond.path);
        case 'writesPartitioned':
            return writesPartitioned(board, cond.resources ?? []);
        default:
            return false;
    }
}

/** Live status of the topology requirements while the player builds (metric requirements need a deploy) */
export function topologyRequirements(def: ChallengeDefinition, board: Board): RequirementResult[] {
    return def.requirements
        .filter((r) => r.kind === 'topology')
        .map((r) => ({ label: r.label, passed: topologyPasses(board, r.condition) }));
}

// ── Deploy Scoring ───────────────────────────────────────────────────

export function metricPasses(summary: RunSummary, cond: MetricCondition): boolean {
    return compare(summary[cond.metric], cond.operator, cond.value);
}

/**
 * Stars for a deploy run. Every requirement must hold; then the stars are the highest tier whose
 * thresholds the run met (tiers are cumulative: ★3 implies ★2 implies ★1).
 */
export function scoreDeploy(def: ChallengeDefinition, board: Board, summary: RunSummary): DeployResult {
    const requirements: RequirementResult[] = def.requirements.map((r) =>
        r.kind === 'topology'
            ? { label: r.label, passed: topologyPasses(board, r.condition) }
            : { label: r.label, passed: metricPasses(summary, r.condition), actual: summary[r.condition.metric] },
    );
    const requirementsPassed = requirements.every((r) => r.passed);

    const tiers = starTiers(def.sloP95Ms, def.budget).map((tier) => ({
        label: tier.label,
        thresholds: tier.thresholds.map((condition) => ({
            condition,
            actual: summary[condition.metric],
            passed: metricPasses(summary, condition),
        })),
        earned: false,
    }));

    let stars = 0;
    if (requirementsPassed) {
        for (let tier = tiers.length; tier >= 1; tier--) {
            if (tiers[tier - 1]?.thresholds.every((t) => t.passed)) {
                stars = tier;
                break;
            }
        }
    }
    for (let i = 0; i < stars; i++) {
        const tier = tiers[i];
        if (tier) tier.earned = true;
    }

    return { summary, stars, requirements, requirementsPassed, tiers };
}

// ── Personal best ────────────────────────────────────────────────────

/** The run that counts as a personal best: more stars, then lower cost, then lower P95 */
export function isBetterRun(
    candidate: { stars: number; cost: number; p95: number },
    best: { stars: number; cost: number | undefined; p95: number | undefined } | undefined,
): boolean {
    if (candidate.stars <= 0) return false;
    if (!best || best.cost === undefined || best.p95 === undefined) return candidate.stars >= (best?.stars ?? 0);
    if (candidate.stars !== best.stars) return candidate.stars > best.stars;
    if (candidate.cost !== best.cost) return candidate.cost < best.cost;
    return candidate.p95 < best.p95;
}
