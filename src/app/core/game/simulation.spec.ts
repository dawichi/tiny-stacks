import type { Board, Connection, PlacedService } from './game-state.service';
import { type ServiceSettings, ServiceType } from './service-types.config';
import { RequestMethod, type RunSummary, type SimOutage, type TrafficPattern } from './sim-types';
import { Simulation } from './simulation';

const STEP_MS = 1000 / 60;
const { GET, POST } = RequestMethod;

let nextId = 0;

function svc(type: ServiceType, settings?: ServiceSettings): PlacedService {
    nextId++;
    return { id: `${type}-${nextId}`, type, gridX: nextId * 3, gridY: 0, ...(settings ? { settings } : {}) };
}

/** Output port of `from` to input port of `to`, by the port layout in service-types.config */
function link(
    from: PlacedService,
    to: PlacedService,
    filter?: Connection['filter'],
    sourcePortIndex?: number,
): Connection {
    const sourcePort =
        sourcePortIndex ?? (from.type === ServiceType.ORIGIN || from.type === ServiceType.DATABASE ? 0 : 1);
    return {
        id: `conn-${from.id}-${to.id}-${sourcePort}`,
        source: { serviceId: from.id, portIndex: sourcePort },
        target: { serviceId: to.id, portIndex: 0 },
        ...(filter ? { filter } : {}),
    };
}

function traffic(pattern: Partial<TrafficPattern> & Pick<TrafficPattern, 'distribution'>): TrafficPattern {
    return { requestsPerSecond: 10, phases: [{ label: 'Run', durationMs: 10000, requestsPerSecond: 10 }], ...pattern };
}

function runBoard(
    board: Board,
    origin: PlacedService,
    pattern: TrafficPattern,
    outages: SimOutage[] = [],
    seed = 7,
): { summary: RunSummary; sim: Simulation } {
    const sim = new Simulation(seed);
    sim.setTraffic(new Map([[origin.id, pattern]]));
    sim.startRun(outages);
    for (let i = 0; i < 60 * 120; i++) {
        sim.step(board, STEP_MS);
        const run = sim.runState();
        if (run?.finished && run.summary) return { summary: run.summary, sim };
    }
    throw new Error('Run did not finish');
}

describe('Simulation v2 mechanics', () => {
    it('repeats a run exactly with the same seed', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, rest], connections: [link(origin, rest)] };
        const pattern = traffic({ distribution: [{ method: GET, resource: 'products', weight: 1, keys: 50 }] });
        expect(runBoard(board, origin, pattern).summary).toEqual(runBoard(board, origin, pattern).summary);
    });

    it('varies processing time so P95 sits above the average', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, rest], connections: [link(origin, rest)] };
        const { summary } = runBoard(
            board,
            origin,
            traffic({ distribution: [{ method: GET, resource: 'a', weight: 1 }] }),
        );
        expect(summary.errorRate).toBe(0);
        expect(summary.p95Latency).toBeGreaterThan(summary.avgLatency * 1.4);
    });

    it('limits a Cache to its size, so a larger Cache hits more often on a long tail', () => {
        const hitRate = (cacheSize: 'small' | 'large') => {
            const origin = svc(ServiceType.ORIGIN);
            const cache = svc(ServiceType.CACHE, { cacheSize });
            const db = svc(ServiceType.DATABASE);
            const board = { services: [origin, cache, db], connections: [link(origin, cache), link(cache, db)] };
            const pattern = traffic({
                distribution: [{ method: GET, resource: 'products', weight: 1, keys: 300, skew: 0.9 }],
                phases: [{ label: 'Run', durationMs: 20000, requestsPerSecond: 40 }],
            });
            const { sim } = runBoard(board, origin, pattern);
            const stats = sim.visuals(board.services).get(cache.id)?.cacheStats;
            if (!stats) throw new Error('missing cache stats');
            expect(stats.cachedResources).toBeLessThanOrEqual(stats.capacity);
            return stats.hitCount / (stats.hitCount + stats.missCount);
        };
        expect(hitRate('large')).toBeGreaterThan(hitRate('small') + 0.1);
    });

    it('lets a Load Balancer retry a request on another target when one is down', () => {
        const build = (withLb: boolean) => {
            const origin = svc(ServiceType.ORIGIN);
            const a = svc(ServiceType.REST_SERVICE);
            const b = svc(ServiceType.REST_SERVICE);
            if (!withLb) {
                return {
                    origin,
                    a,
                    board: { services: [origin, a, b], connections: [link(origin, a), link(origin, b)] },
                };
            }
            const lb = svc(ServiceType.LOAD_BALANCER);
            return {
                origin,
                a,
                board: {
                    services: [origin, lb, a, b],
                    connections: [link(origin, lb), link(lb, a, undefined, 1), link(lb, b, undefined, 2)],
                },
            };
        };
        const pattern = traffic({ distribution: [{ method: GET, resource: 'a', weight: 1 }] });
        const split = build(false);
        const balanced = build(true);
        const outage = (id: string) => [{ serviceId: id, atMs: 2000, durationMs: 5000 }];
        const withoutLb = runBoard(split.board, split.origin, pattern, outage(split.a.id)).summary;
        const withLb = runBoard(balanced.board, balanced.origin, pattern, outage(balanced.a.id)).summary;
        expect(withoutLb.errorRate).toBeGreaterThan(15);
        expect(withLb.errorRate).toBe(0);
    });

    it('acknowledges fire-and-forget writes at a queue, rejects sync writes, and tracks write lag', () => {
        const origin = svc(ServiceType.ORIGIN);
        const mq = svc(ServiceType.MESSAGE_QUEUE);
        const db = svc(ServiceType.DATABASE);
        const board = { services: [origin, mq, db], connections: [link(origin, mq), link(mq, db)] };
        const pattern = traffic({
            distribution: [
                { method: POST, resource: 'orders', weight: 3 },
                { method: POST, resource: 'payments', weight: 1, sync: true },
            ],
        });
        const { summary } = runBoard(board, origin, pattern);
        expect(summary.errorRate).toBeGreaterThan(15);
        expect(summary.errorRate).toBeLessThan(35);
        expect(summary.lostWrites).toBe(0);
        expect(summary.writeLagP95).toBeGreaterThan(0);
    });

    it('counts acknowledged writes that never reach the Database as lost', () => {
        const origin = svc(ServiceType.ORIGIN);
        const mq = svc(ServiceType.MESSAGE_QUEUE);
        const board = { services: [origin, mq], connections: [link(origin, mq)] };
        const { summary } = runBoard(
            board,
            origin,
            traffic({ distribution: [{ method: POST, resource: 'orders', weight: 1 }] }),
        );
        expect(summary.errorRate).toBe(0);
        expect(summary.lostWrites).toBeGreaterThan(90);
    });

    it('blocks bots at a Gateway and leaves them out of the player metrics', () => {
        const origin = svc(ServiceType.ORIGIN);
        const gw = svc(ServiceType.API_GATEWAY);
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, gw, rest], connections: [link(origin, gw), link(gw, rest)] };
        const pattern = traffic({
            distribution: [
                { method: GET, resource: 'products', weight: 1 },
                { method: GET, resource: 'products', weight: 1, bot: true },
            ],
        });
        const { summary } = runBoard(board, origin, pattern);
        expect(summary.botsBlocked).toBeGreaterThan(30);
        expect(summary.completed).toBeGreaterThan(30);
        expect(summary.completed).toBeLessThan(70);
        expect(summary.errorRate).toBe(0);
    });

    it('routes by resource with path rules', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const mq = svc(ServiceType.MESSAGE_QUEUE);
        const db = svc(ServiceType.DATABASE);
        const board = {
            services: [origin, rest, mq, db],
            connections: [
                link(origin, rest),
                link(rest, mq, { methods: [], weight: 100, resources: ['orders'] }),
                link(rest, db, { methods: [], weight: 100, resources: ['payments'] }),
                link(mq, db),
            ],
        };
        const pattern = traffic({
            distribution: [
                { method: POST, resource: 'orders', weight: 1 },
                { method: POST, resource: 'payments', weight: 1, sync: true },
            ],
        });
        expect(runBoard(board, origin, pattern).summary.errorRate).toBe(0);
    });

    it('retries failed attempts after a backoff when the Origin allows retries', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, rest], connections: [link(origin, rest)] };
        const outage = [{ serviceId: rest.id, atMs: 3000, durationMs: 500 }];
        const base = { distribution: [{ method: GET, resource: 'a', weight: 1 }] };
        const noRetry = runBoard(board, origin, traffic(base), outage).summary;
        const retry = runBoard(board, origin, traffic({ ...base, retries: 2, backoffMs: 400 }), outage).summary;
        expect(noRetry.failed).toBeGreaterThan(3);
        expect(retry.failed).toBe(0);
    });

    it('abandons attempts that exceed the client timeout', () => {
        const origin = svc(ServiceType.ORIGIN);
        const db = svc(ServiceType.DATABASE);
        const board = { services: [origin, db], connections: [link(origin, db)] };
        const pattern = traffic({
            distribution: [{ method: GET, resource: 'a', weight: 1 }],
            phases: [{ label: 'Run', durationMs: 10000, requestsPerSecond: 30 }],
            timeoutMs: 300,
        });
        const { summary } = runBoard(board, origin, pattern);
        expect(summary.failed).toBeGreaterThan(0);
        expect(summary.p95Latency).toBeLessThanOrEqual(300);
    });

    it('rejects requests over a Gateway rate limit', () => {
        const origin = svc(ServiceType.ORIGIN);
        const gw = svc(ServiceType.API_GATEWAY, { rateLimit: 10 });
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, gw, rest], connections: [link(origin, gw), link(gw, rest)] };
        const pattern = traffic({
            distribution: [{ method: GET, resource: 'a', weight: 1 }],
            phases: [{ label: 'Run', durationMs: 10000, requestsPerSecond: 20 }],
        });
        const { summary } = runBoard(board, origin, pattern);
        expect(summary.errorRate).toBeGreaterThan(40);
        expect(summary.errorRate).toBeLessThan(60);
    });

    it('slows a service down during a slowdown outage without failing it', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const board = { services: [origin, rest], connections: [link(origin, rest)] };
        const base = traffic({ distribution: [{ method: GET, resource: 'a', weight: 1 }] });
        const normal = runBoard(board, origin, base).summary;
        const slowed = runBoard(board, origin, base, [
            { serviceId: rest.id, atMs: 0, durationMs: 10000, slowdown: 3 },
        ]).summary;
        expect(slowed.errorRate).toBe(0);
        expect(slowed.avgLatency).toBeGreaterThan(normal.avgLatency * 2);
    });

    it('answers reads at a Read Replica and fails writes there', () => {
        const origin = svc(ServiceType.ORIGIN);
        const replica = svc(ServiceType.READ_REPLICA);
        const board = { services: [origin, replica], connections: [link(origin, replica)] };
        const pattern = traffic({
            distribution: [
                { method: GET, resource: 'products', weight: 3 },
                { method: POST, resource: 'orders', weight: 1 },
            ],
        });
        const { summary, sim } = runBoard(board, origin, pattern);
        expect(summary.errorRate).toBeGreaterThan(15);
        expect(summary.errorRate).toBeLessThan(35);
        expect(summary.dbOperations).toBe(0);
        expect(sim.runState()?.report?.services.find((s) => s.serviceId === replica.id)?.failures.readOnly).toBe(
            summary.failed,
        );
    });

    it('splits reads across Read Replicas so the Database only takes writes', () => {
        const origin = svc(ServiceType.ORIGIN);
        const rest = svc(ServiceType.REST_SERVICE);
        const db = svc(ServiceType.DATABASE);
        const r1 = svc(ServiceType.READ_REPLICA);
        const r2 = svc(ServiceType.READ_REPLICA);
        const reads = { methods: [GET], weight: 100 };
        const writes = { methods: [POST], weight: 100 };
        const pattern = traffic({
            distribution: [
                { method: GET, resource: 'products', weight: 9, keys: 5000, skew: 0 },
                { method: POST, resource: 'orders', weight: 1 },
            ],
            phases: [{ label: 'Run', durationMs: 15000, requestsPerSecond: 30 }],
        });
        const alone = runBoard(
            { services: [origin, rest, db], connections: [link(origin, rest), link(rest, db)] },
            origin,
            pattern,
        );
        const split = runBoard(
            {
                services: [origin, rest, db, r1, r2],
                connections: [link(origin, rest), link(rest, db, writes), link(rest, r1, reads), link(rest, r2, reads)],
            },
            origin,
            pattern,
        );
        expect(alone.summary.errorRate).toBeGreaterThan(10);
        expect(split.summary.errorRate).toBe(0);
        expect(split.summary.dbOperations).toBeLessThan(alone.summary.dbOperations / 3);
    });

    describe('autoscaling', () => {
        const surge = traffic({
            distribution: [{ method: GET, resource: 'a', weight: 1 }],
            phases: [
                { label: 'Quiet', durationMs: 8000, requestsPerSecond: 10 },
                { label: 'Surge', durationMs: 15000, requestsPerSecond: 100 },
                { label: 'Quiet again', durationMs: 20000, requestsPerSecond: 10 },
            ],
        });

        function scaled(settings?: ServiceSettings) {
            const origin = svc(ServiceType.ORIGIN);
            const rest = svc(ServiceType.REST_SERVICE, settings);
            const board = { services: [origin, rest], connections: [link(origin, rest)] };
            const sim = new Simulation(7);
            sim.setTraffic(new Map([[origin.id, surge]]));
            sim.startRun();
            const instances: number[] = [];
            for (let i = 0; i < 60 * 120; i++) {
                sim.step(board, STEP_MS);
                if (i % 60 === 0) instances.push(sim.visuals(board.services).get(rest.id)?.instances ?? 0);
                const run = sim.runState();
                if (run?.finished && run.summary && run.report) {
                    const stats = run.report.services.find((s) => s.serviceId === rest.id);
                    return { summary: run.summary, instances, stats };
                }
            }
            throw new Error('Run did not finish');
        }

        it('adds instances under load, after a warm-up, and drops them when it calms down', () => {
            const { summary, instances, stats } = scaled({ autoscale: true });
            expect(instances.slice(0, 8).every((n) => n === 1)).toBe(true);
            expect(Math.max(...instances)).toBe(4);
            expect(stats?.peakInstances).toBe(4);
            // Warm-up: the surge starts at 8 s and the first new instance only takes requests 3 s after it is asked for
            expect(instances[9]).toBe(1);
            expect(instances.at(-1)).toBeLessThan(4);
            expect(summary.errorRate).toBeLessThan(15);
        });

        it('bills every instance, warming ones included, and costs less than running four all the time', () => {
            const fixed = scaled();
            const auto = scaled({ autoscale: true });
            const runSeconds = 43;
            expect(fixed.summary.cost).toBeCloseTo(2 * runSeconds, 0);
            expect(auto.summary.cost).toBeGreaterThan(fixed.summary.cost * 1.5);
            expect(auto.summary.cost).toBeLessThan(4 * 2 * runSeconds * 0.75);
            expect(auto.stats?.cost).toBeCloseTo(auto.summary.cost, 5);
            expect(auto.summary.errorRate).toBeLessThan(fixed.summary.errorRate / 3);
        });

        it('stays at one instance when autoscaling is off', () => {
            const { instances, stats } = scaled();
            expect(instances.every((n) => n === 1)).toBe(true);
            expect(stats?.peakInstances).toBe(1);
        });
    });
});
