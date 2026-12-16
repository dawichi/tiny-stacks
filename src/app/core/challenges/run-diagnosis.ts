import type { Board, PlacedService } from '../game/game-state.service';
import {
    AUTOSCALE,
    autoscales,
    CACHE_SIZE_ORDER,
    CACHE_SIZES,
    type CacheSize,
    cacheSizeOf,
    DB_OPERATION_COST,
    getServiceConfig,
    ServiceType,
    serviceCostPerSecond,
} from '../game/service-types.config';
import type { FailureCause, RunReport, ServiceRunStats } from '../game/sim-types';
import type { ChallengeDefinition, DeployResult } from './challenge.model';
import { SLO_ERROR_RATE } from './challenge-conditions';

/**
 * Post-deploy diagnosis: turns a run's report into a short list of findings with a next step each.
 * Pure: the results dialog shows it, and the tests check it on every level's reference boards.
 */

/** `problem` blocks a star, `warning` is worth a look, `good` is a clean run */
export type FindingTone = 'problem' | 'warning' | 'good';

export interface RunFinding {
    tone: FindingTone;
    title: string;
    detail: string;
    /** The service the finding is about, when there is one */
    serviceId?: string;
}

const MAX_FINDINGS = 4;
/** A failure source must account for at least this share of failed attempts to get its own finding */
const FAILURE_SHARE = 0.15;
/** Replicas are spare when one fewer of them would still be busy less than this share of the time */
const SPARE_UTILIZATION = 0.7;

/** Display names: the type name, numbered by board order when a type appears more than once */
export function serviceLabels(board: Board): Map<string, string> {
    const totals = new Map<ServiceType, number>();
    for (const svc of board.services) totals.set(svc.type, (totals.get(svc.type) ?? 0) + 1);
    const seen = new Map<ServiceType, number>();
    const labels = new Map<string, string>();
    for (const svc of board.services) {
        const name = getServiceConfig(svc.type).name;
        const index = (seen.get(svc.type) ?? 0) + 1;
        seen.set(svc.type, index);
        labels.set(svc.id, (totals.get(svc.type) ?? 0) > 1 ? `${name} ${index}` : name);
    }
    return labels;
}

export function diagnoseRun(
    def: ChallengeDefinition,
    board: Board,
    result: DeployResult,
    report: RunReport,
): RunFinding[] {
    const labels = serviceLabels(board);
    const byId = new Map(board.services.map((s) => [s.id, s]));
    const stats = new Map(report.services.map((s) => [s.serviceId, s]));
    const context: Context = { def, board, result, report, labels, byId, stats };

    const findings = [...failureFindings(context), ...latencyFindings(context), ...writeFindings(context)];
    findings.push(...costFindings(context));
    if (findings.length === 0 && result.stars === 3) findings.push(cleanRun(context));
    return findings.slice(0, MAX_FINDINGS);
}

interface Context {
    def: ChallengeDefinition;
    board: Board;
    result: DeployResult;
    report: RunReport;
    labels: Map<string, string>;
    byId: Map<string, PlacedService>;
    stats: Map<string, ServiceRunStats>;
}

// ── Failures ─────────────────────────────────────────────────────────

function failureFindings(ctx: Context): RunFinding[] {
    const { summary } = ctx.result;
    if (summary.failed === 0) return [];
    const sources: { serviceId: string; cause: FailureCause; count: number }[] = [];
    for (const svc of ctx.report.services) {
        for (const [cause, count] of Object.entries(svc.failures) as [FailureCause, number][]) {
            if (count > 0) sources.push({ serviceId: svc.serviceId, cause, count });
        }
    }
    const total = sources.reduce((sum, s) => sum + s.count, 0);
    if (total === 0) return [];
    const tone: FindingTone = summary.errorRate >= SLO_ERROR_RATE ? 'problem' : 'warning';
    return sources
        .sort((a, b) => b.count - a.count)
        .filter((s, i) => i === 0 || s.count >= total * FAILURE_SHARE)
        .slice(0, 2)
        .map((s) => ({ tone, serviceId: s.serviceId, ...describeFailure(ctx, s.serviceId, s.cause, s.count) }));
}

function describeFailure(
    ctx: Context,
    serviceId: string,
    cause: FailureCause,
    count: number,
): { title: string; detail: string } {
    const name = ctx.labels.get(serviceId) ?? 'A service';
    const type = ctx.byId.get(serviceId)?.type;
    const requests = count === 1 ? '1 request' : `${count} requests`;
    switch (cause) {
        case 'overloaded': {
            const peak = Math.round((ctx.stats.get(serviceId)?.peakLoad ?? 1) * 100);
            return {
                title: `${name} ran out of room`,
                detail: `${requests} turned away because its queue was full (peak load ${peak}%). ${capacityHint(ctx, serviceId)}`,
            };
        }
        case 'down':
            return {
                title: `${name} went down`,
                detail: isBalanced(ctx, serviceId)
                    ? `${requests} ${count === 1 ? 'was' : 'were'} lost while it was down: the ones it was holding, plus any its Load Balancer had nowhere else to send. Client retries recover some of them.`
                    : `${requests} hit it during the outage. Put a Load Balancer in front with a second target, so traffic routes around the dead one.`,
            };
        case 'noRoute':
            return {
                title: `${name} had nowhere to send ${requests}`,
                detail:
                    type === ServiceType.ORIGIN
                        ? 'None of its connections accepts them. Connect it onward, or check the route rules.'
                        : 'None of its outgoing connections accepts them. Check the route and path rules on its connections, or connect it onward.',
            };
        case 'rateLimited':
            return {
                title: `The rate limit rejected ${requests}`,
                detail: `Real users were turned away at ${name}. Raise the limit, or add capacity behind it so a higher limit is safe.`,
            };
        case 'readOnly':
            return {
                title: `${name} can't take writes`,
                detail: `${requests} ${count === 1 ? 'was a write' : 'were writes'}. A Read Replica only answers reads: give the connection into it a GET-only rule and send writes to the Database.`,
            };
        case 'needsAnswer':
            return {
                title: `${name} can't answer ${requests}`,
                detail: 'A Message Queue only acknowledges writes that can wait. Route reads and confirmed writes (like payments) past it.',
            };
        case 'backlogFull':
            return {
                title: `${name}'s backlog filled up`,
                detail: `${requests} rejected because its consumers could not keep up. Make what it delivers to faster, or add capacity there.`,
            };
        case 'timeout':
            return {
                title: `Clients gave up waiting at ${name}`,
                detail: `${requests} took longer than the client timeout while there. ${retriesAmplify(ctx) ? 'Every timeout comes back as a retry and piles on more load: a Gateway rate limit turns the surge away early instead.' : capacityHint(ctx, serviceId)}`,
            };
        case 'unfinished':
            return {
                title: `${name} was still busy when the run ended`,
                detail: `${requests} never got an answer and count as failures. ${capacityHint(ctx, serviceId)}`,
            };
    }
}

/** A Load Balancer sends to this service and to at least one other target */
function isBalanced(ctx: Context, serviceId: string): boolean {
    return ctx.board.connections.some((c) => {
        if (c.target.serviceId !== serviceId) return false;
        if (ctx.byId.get(c.source.serviceId)?.type !== ServiceType.LOAD_BALANCER) return false;
        return ctx.board.connections.some(
            (other) => other.source.serviceId === c.source.serviceId && other.target.serviceId !== serviceId,
        );
    });
}

/** The level's clients retry failed attempts */
function retriesAmplify(ctx: Context): boolean {
    return ctx.def.traffic.some((t) => (t.pattern.retries ?? 0) > 0);
}

/** What adds capacity at this service, in the terms of what the level offers */
function capacityHint(ctx: Context, serviceId: string): string {
    const svc = ctx.byId.get(serviceId);
    const offers = (type: ServiceType) => ctx.def.palette.includes(type);
    switch (svc?.type) {
        case ServiceType.DATABASE:
            if (offers(ServiceType.DATABASE)) {
                return 'Reads can be cached, but writes only scale by splitting them: add a Database and give each resource one home with path rules.';
            }
            if (offers(ServiceType.READ_REPLICA)) {
                return 'Send reads to Read Replicas with GET-only rules, so only writes reach the Database.';
            }
            return 'Serve repeated reads from a Cache, or move writes that can wait onto a Message Queue.';
        case ServiceType.READ_REPLICA:
            return 'Add another Read Replica and split reads between them.';
        case ServiceType.REST_SERVICE:
            if (autoscales(svc.type, svc.settings)) {
                return `New instances take ${AUTOSCALE.warmupMs / 1000} s to warm up, and it stops at ${AUTOSCALE.maxInstances}: a jump faster than that outruns it.`;
            }
            if (ctx.def.teaches.includes('autoscaling') || ctx.def.uses.includes('autoscaling')) {
                return 'Turn on autoscaling in its inspector, so instances follow the load.';
            }
            return 'Run more replicas behind a Load Balancer.';
        case ServiceType.CACHE:
            return 'A bigger Cache keeps more keys, so fewer reads go past it.';
        default:
            return 'Spread the load across more services, or cut what reaches it.';
    }
}

// ── Latency ──────────────────────────────────────────────────────────

function latencyFindings(ctx: Context): RunFinding[] {
    const { summary } = ctx.result;
    if (summary.completed === 0 || summary.p95Latency < ctx.def.sloP95Ms) return [];
    const candidates = ctx.report.services.filter((s) => ctx.byId.get(s.serviceId)?.type !== ServiceType.ORIGIN);
    const totalTime = candidates.reduce((sum, s) => sum + s.requestTimeMs, 0);
    const slowest = [...candidates].sort((a, b) => b.requestTimeMs - a.requestTimeMs)[0];
    if (!slowest || totalTime <= 0) return [];

    const name = ctx.labels.get(slowest.serviceId) ?? 'One service';
    const share = Math.round((slowest.requestTimeMs / totalTime) * 100);
    const perRequest = Math.round(slowest.requestTimeMs / Math.max(1, summary.completed + summary.failed));
    const peak = [...ctx.report.timeline].sort((a, b) => b.p95Latency - a.p95Latency)[0];
    const when =
        peak && peak.p95Latency > 0
            ? ` Latency peaked at ${Math.round(peak.p95Latency)} ms around ${Math.round(peak.atMs / 1000)}s (${peak.phase}).`
            : '';
    return [
        {
            tone: 'problem',
            serviceId: slowest.serviceId,
            title: `Most of the waiting happened at ${name}`,
            detail: `${share}% of the time requests spent in services, about ${perRequest} ms each.${when} ${capacityHint(ctx, slowest.serviceId)}`,
        },
    ];
}

// ── Writes ───────────────────────────────────────────────────────────

function writeFindings(ctx: Context): RunFinding[] {
    const lost = ctx.result.summary.lostWrites;
    if (lost === 0) return [];
    return [
        {
            tone: 'problem',
            title: lost === 1 ? '1 acknowledged write was lost' : `${lost} acknowledged writes were lost`,
            detail: 'A queue told the client "saved", then the write never reached the end of its path: dropped from a full backlog, or still queued when the run ended. Give its consumers a faster place to deliver.',
        },
    ];
}

// ── Cost ─────────────────────────────────────────────────────────────

function costFindings(ctx: Context): RunFinding[] {
    const { summary, stars, requirementsPassed } = ctx.result;
    const over = summary.cost - ctx.def.budget;
    if (over <= 0 || !requirementsPassed || stars < 2) return [];

    const seconds = summary.durationMs / 1000;
    const items = ctx.board.services
        .filter((s) => s.type !== ServiceType.ORIGIN)
        .map((s) => ({
            serviceId: s.id as string | undefined,
            label: ctx.labels.get(s.id) ?? '',
            cost: ctx.stats.get(s.id)?.cost ?? serviceCostPerSecond(s.type, s.settings) * seconds,
        }));
    const dbCost = summary.dbOperations * DB_OPERATION_COST;
    if (dbCost > 0) items.push({ serviceId: undefined, label: 'Database operations', cost: dbCost });
    const top = items
        .sort((a, b) => b.cost - a.cost)
        .slice(0, 3)
        .map((i) => `${i.label} $${Math.round(i.cost)}`)
        .join(', ');

    const hints: string[] = [];
    const spare = spareReplica(ctx);
    if (spare) {
        hints.push(
            `Your ${spare.count} ${spare.name}s averaged ${Math.round(spare.utilization * 100)}% busy: one fewer could carry the load.`,
        );
    }
    for (const svc of ctx.board.services) {
        if (svc.type !== ServiceType.CACHE) continue;
        const size = cacheSizeOf(svc.settings);
        if (CACHE_SIZE_ORDER.indexOf(size) <= CACHE_SIZE_ORDER.indexOf(presetCacheSize(ctx, svc))) continue;
        hints.push(
            `${ctx.labels.get(svc.id)} is set to ${CACHE_SIZES[size].label}: see if a smaller size holds enough keys.`,
        );
    }
    if (dbCost > summary.cost * 0.3)
        hints.push('Paid Database operations are a big share: a Cache in front cuts them.');
    const advice = hints
        .slice(0, 2)
        .map((h) => ` ${h}`)
        .join('');
    return [{ tone: 'problem', title: `$${Math.ceil(over)} over budget`, detail: `Biggest costs: ${top}.${advice}` }];
}

/** The size the level pre-placed this Cache with (the default size for one the player placed) */
function presetCacheSize(ctx: Context, svc: PlacedService): CacheSize {
    const preset = ctx.def.services.find((s) => s.type === svc.type && s.gridX === svc.gridX && s.gridY === svc.gridY);
    return cacheSizeOf(preset?.settings);
}

/** Replicated slow workers whose combined busy time fits in one fewer of them (autoscaled ones size themselves) */
function spareReplica(ctx: Context): { name: string; count: number; utilization: number } | undefined {
    for (const type of [ServiceType.REST_SERVICE, ServiceType.DATABASE, ServiceType.READ_REPLICA]) {
        const replicas = ctx.report.services.filter((s) => {
            const svc = ctx.byId.get(s.serviceId);
            return svc?.type === type && !autoscales(svc.type, svc.settings);
        });
        if (replicas.length < 2) continue;
        const total = replicas.reduce((sum, s) => sum + s.utilization, 0);
        if (total / (replicas.length - 1) < SPARE_UTILIZATION) {
            return { name: getServiceConfig(type).name, count: replicas.length, utilization: total / replicas.length };
        }
    }
    return undefined;
}

function cleanRun(ctx: Context): RunFinding {
    const { summary } = ctx.result;
    const slack = Math.round(ctx.def.sloP95Ms - summary.p95Latency);
    const saved = Math.floor(ctx.def.budget - summary.cost);
    return {
        tone: 'good',
        title: 'No bottleneck found',
        detail: `P95 had ${slack} ms to spare and the run came in $${saved} under budget.`,
    };
}
