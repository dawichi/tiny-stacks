import {
    type Board,
    canConnectOnBoard,
    canPlaceOnBoard,
    createConnectionId,
    createServiceId,
    GRID_CONFIG,
} from '../game/game-state.service';
import { getServiceConfig, PortDirection, type ServiceSettings, ServiceType } from '../game/service-types.config';
import { seedFromString } from '../game/sim-random';
import { type RequestMethod, type RunReport, WRITE_METHODS } from '../game/sim-types';
import { Simulation } from '../game/simulation';
import type { ChallengeDefinition, DeployResult } from './challenge.model';
import { CHALLENGE_DEFINITIONS } from './challenge-definitions';
import { buildChallengeSetup, offersAutoscale, scoreDeploy } from './challenge-evaluation';

/**
 * Reference boards for every level, as data: lists of edits applied to the level's starting board.
 * `balance.spec.ts` deploys each one and checks the level is balanced (see the ADR 0001 rules):
 *
 * - the starting board does not meet the SLO (at most 1 star);
 * - every `withoutConcept` board (the best attempts that skip the level's lesson) earns at most 1 star;
 * - `intended` earns 3 stars with margin, on the level seed and on other seeds;
 * - `overbuilt` (throwing more hardware at it) meets the SLO but goes over budget.
 *
 * Services are referenced by their index in the level definition, or by the name given when placed.
 */
type Ref = number | string;

export type FixtureOp =
    | { place: ServiceType; as: string; at: [number, number] }
    | {
          connect: [Ref, Ref];
          methods?: readonly RequestMethod[];
          resources?: readonly string[];
          fromPort?: number;
      }
    | { disconnect: [Ref, Ref] }
    | { rule: [Ref, Ref]; methods: readonly RequestMethod[]; resources?: readonly string[] }
    | { settings: Ref; value: ServiceSettings };

export interface LevelFixtures {
    withoutConcept: FixtureOp[][];
    intended: FixtureOp[];
    overbuilt: FixtureOp[];
}

const GET_ONLY = ['GET'] as readonly RequestMethod[];
const WRITES = WRITE_METHODS;

/** Shared building blocks */
const cacheReads = (from: Ref, db: Ref, at: [number, number]): FixtureOp[] => [
    { place: ServiceType.CACHE, as: 'cache', at },
    { connect: [from, 'cache'], methods: GET_ONLY },
    { connect: ['cache', db] },
];
const queueWrites = (from: Ref, db: Ref, at: [number, number]): FixtureOp[] => [
    { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at },
    { connect: [from, 'mq'], methods: WRITES },
    { connect: ['mq', db] },
];

const UNRELIABLE_LB: FixtureOp[] = [
    { place: ServiceType.LOAD_BALANCER, as: 'lb', at: [3, 6] },
    { disconnect: [0, 1] },
    { disconnect: [0, 2] },
    { connect: [0, 'lb'] },
    { connect: ['lb', 1], fromPort: 1 },
    { connect: ['lb', 2], fromPort: 2 },
];

const FLASH_SALE_BOTH: FixtureOp[] = [
    ...cacheReads(1, 2, [9, 3]),
    ...queueWrites(1, 2, [9, 8]),
    { disconnect: [1, 2] },
];

const SCRAPERS_GATEWAY: FixtureOp[] = [
    { place: ServiceType.API_GATEWAY, as: 'gw', at: [3, 6] },
    { disconnect: [0, 1] },
    { connect: [0, 'gw'] },
    { connect: ['gw', 1] },
];

const CHECKOUT_PATHS: FixtureOp[] = [
    { place: ServiceType.CACHE, as: 'cache', at: [11, 3] },
    { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [11, 8] },
    { connect: [2, 'cache'], resources: ['products', 'users', 'payments'] },
    { connect: ['cache', 3] },
    { connect: [2, 'mq'], resources: ['orders'] },
    { connect: ['mq', 3] },
    { disconnect: [2, 3] },
];

const RETRY_RATE_LIMIT: FixtureOp[] = [{ settings: 1, value: { rateLimit: 70 } }];

const LAUNCH_PATHS = ['products', 'users', 'payments'];
const LAUNCH_INTENDED: FixtureOp[] = [
    { place: ServiceType.API_GATEWAY, as: 'gw', at: [3, 6] },
    { place: ServiceType.LOAD_BALANCER, as: 'lb', at: [6, 6] },
    { place: ServiceType.CACHE, as: 'cache', at: [12, 3] },
    { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [12, 8] },
    { settings: 'cache', value: { cacheSize: 'medium' } },
    { connect: [0, 'gw'] },
    { connect: ['gw', 'lb'] },
    { connect: ['lb', 1], fromPort: 1 },
    { connect: ['lb', 2], fromPort: 2 },
    { connect: [1, 'cache'], resources: LAUNCH_PATHS },
    { connect: [2, 'cache'], resources: LAUNCH_PATHS },
    { connect: ['cache', 3] },
    { connect: [1, 'mq'], resources: ['orders'] },
    { connect: [2, 'mq'], resources: ['orders'] },
    { connect: ['mq', 3] },
];

const CATALOG_REPLICAS = (count: number): FixtureOp[] => [
    ...(
        [
            [10, 1],
            [10, 9],
            [10, 5],
        ] as [number, number][]
    )
        .slice(0, count)
        .flatMap((at, i): FixtureOp[] => [
            { place: ServiceType.READ_REPLICA, as: `replica${i}`, at },
            { connect: [1, `replica${i}`], methods: GET_ONLY },
        ]),
    { rule: [1, 2], methods: WRITES },
];

const WRITE_WALL_SPLIT: FixtureOp[] = [
    { place: ServiceType.DATABASE, as: 'db2', at: [15, 9] },
    { rule: [1, 2], methods: [], resources: ['orders', 'products'] },
    { connect: [1, 'db2'], resources: ['payments', 'users'] },
];

const LUNCH_STATIC = (count: number): FixtureOp[] =>
    (
        [
            [8, 1],
            [8, 9],
        ] as [number, number][]
    )
        .slice(0, count - 1)
        .flatMap((at, i): FixtureOp[] => [
            { place: ServiceType.REST_SERVICE, as: `rest${i + 2}`, at },
            { connect: [0, `rest${i + 2}`] },
        ]);

export const LEVEL_FIXTURES: Record<string, LevelFixtures> = {
    'hot-reads': {
        withoutConcept: [[]],
        intended: [
            { place: ServiceType.CACHE, as: 'cache', at: [9, 3] },
            { connect: [1, 'cache'] },
            { connect: ['cache', 2] },
            { disconnect: [1, 2] },
        ],
        overbuilt: [
            { place: ServiceType.CACHE, as: 'cache', at: [9, 3] },
            { settings: 'cache', value: { cacheSize: 'large' } },
            { connect: [1, 'cache'] },
            { connect: ['cache', 2] },
            { disconnect: [1, 2] },
        ],
    },
    'long-tail': {
        withoutConcept: [[]],
        intended: [{ settings: 2, value: { cacheSize: 'medium' } }],
        overbuilt: [{ settings: 2, value: { cacheSize: 'large' } }],
    },
    'scale-out': {
        withoutConcept: [[{ settings: 2, value: { cacheSize: 'large' } }]],
        intended: [
            { place: ServiceType.REST_SERVICE, as: 'rest2', at: [4, 9] },
            { connect: [0, 'rest2'] },
            { connect: ['rest2', 2] },
        ],
        overbuilt: [
            { place: ServiceType.REST_SERVICE, as: 'rest2', at: [4, 9] },
            { place: ServiceType.REST_SERVICE, as: 'rest3', at: [7, 9] },
            { connect: [0, 'rest2'] },
            { connect: ['rest2', 2] },
            { connect: [0, 'rest3'] },
            { connect: ['rest3', 2] },
        ],
    },
    'unreliable-hosts': {
        withoutConcept: [
            [
                { place: ServiceType.REST_SERVICE, as: 'rest3', at: [7, 6] },
                { connect: [0, 'rest3'] },
                { connect: ['rest3', 3] },
            ],
        ],
        intended: UNRELIABLE_LB,
        overbuilt: [
            ...UNRELIABLE_LB,
            { place: ServiceType.REST_SERVICE, as: 'rest3', at: [7, 6] },
            { connect: ['lb', 'rest3'], fromPort: 1 },
            { connect: ['rest3', 3] },
        ],
    },
    'order-rush': {
        withoutConcept: [[...cacheReads(1, 2, [9, 3]), { rule: [1, 2], methods: WRITES }]],
        intended: [...queueWrites(1, 2, [9, 8]), { rule: [1, 2], methods: GET_ONLY }],
        overbuilt: [
            ...queueWrites(1, 2, [9, 8]),
            ...cacheReads(1, 2, [9, 3]),
            { settings: 'cache', value: { cacheSize: 'large' } },
            { disconnect: [1, 2] },
        ],
    },
    'flash-sale': {
        withoutConcept: [
            [...queueWrites(1, 2, [9, 8]), { rule: [1, 2], methods: GET_ONLY }],
            [...cacheReads(1, 2, [9, 3]), { rule: [1, 2], methods: WRITES }],
        ],
        intended: FLASH_SALE_BOTH,
        overbuilt: [...FLASH_SALE_BOTH, { settings: 'cache', value: { cacheSize: 'large' } }],
    },
    scrapers: {
        withoutConcept: [
            [
                { settings: 2, value: { cacheSize: 'large' } },
                { place: ServiceType.REST_SERVICE, as: 'rest2', at: [7, 9] },
                { connect: [0, 'rest2'] },
                { connect: ['rest2', 2] },
            ],
        ],
        intended: SCRAPERS_GATEWAY,
        overbuilt: [...SCRAPERS_GATEWAY, { settings: 2, value: { cacheSize: 'large' } }],
    },
    checkout: {
        withoutConcept: [[...cacheReads(2, 3, [11, 3]), ...queueWrites(2, 3, [11, 8]), { disconnect: [2, 3] }]],
        intended: CHECKOUT_PATHS,
        overbuilt: [...CHECKOUT_PATHS, { settings: 'cache', value: { cacheSize: 'large' } }],
    },
    'retry-storm': {
        // Hoping the retries sort it out: the storm keeps the system overloaded after the surge
        withoutConcept: [[]],
        intended: RETRY_RATE_LIMIT,
        // A third backend absorbs the surge without a limit, at a higher price
        overbuilt: [
            { place: ServiceType.REST_SERVICE, as: 'rest3', at: [10, 6] },
            { connect: [2, 'rest3'], fromPort: 1 },
            { connect: ['rest3', 5] },
        ],
    },
    'launch-day': {
        withoutConcept: [
            // No Cache: every read reaches the Database
            [
                { place: ServiceType.API_GATEWAY, as: 'gw', at: [3, 6] },
                { place: ServiceType.LOAD_BALANCER, as: 'lb', at: [6, 6] },
                { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [12, 8] },
                { connect: [0, 'gw'] },
                { connect: ['gw', 'lb'] },
                { connect: ['lb', 1], fromPort: 1 },
                { connect: ['lb', 2], fromPort: 2 },
                { connect: [1, 3], resources: LAUNCH_PATHS },
                { connect: [2, 3], resources: LAUNCH_PATHS },
                { connect: [1, 'mq'], resources: ['orders'] },
                { connect: [2, 'mq'], resources: ['orders'] },
                { connect: ['mq', 3] },
            ],
            // No Load Balancer: Origin's random split keeps hitting REST 1 while it is down
            [
                { place: ServiceType.API_GATEWAY, as: 'gw', at: [3, 6] },
                { place: ServiceType.CACHE, as: 'cache', at: [12, 3] },
                { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [12, 8] },
                { settings: 'cache', value: { cacheSize: 'medium' } },
                { connect: [0, 'gw'] },
                { connect: ['gw', 1] },
                { connect: ['gw', 2] },
                { connect: [1, 'cache'], resources: LAUNCH_PATHS },
                { connect: [2, 'cache'], resources: LAUNCH_PATHS },
                { connect: ['cache', 3] },
                { connect: [1, 'mq'], resources: ['orders'] },
                { connect: [2, 'mq'], resources: ['orders'] },
                { connect: ['mq', 3] },
            ],
        ],
        intended: LAUNCH_INTENDED,
        overbuilt: [
            ...LAUNCH_INTENDED,
            { settings: 'cache', value: { cacheSize: 'large' } },
            { place: ServiceType.REST_SERVICE, as: 'rest3', at: [9, 6] },
            { connect: ['lb', 'rest3'], fromPort: 1 },
            { connect: ['rest3', 'cache'], resources: LAUNCH_PATHS },
            { connect: ['rest3', 'mq'], resources: ['orders'] },
        ],
    },
    'catalog-browse': {
        withoutConcept: [
            [],
            // The lesson of chapter 1, at its biggest: reads are too spread out for a Cache to catch
            [
                { place: ServiceType.CACHE, as: 'cache', at: [10, 1] },
                { settings: 'cache', value: { cacheSize: 'large' } },
                { connect: [1, 'cache'], methods: GET_ONLY },
                { connect: ['cache', 2] },
                { rule: [1, 2], methods: WRITES },
            ],
        ],
        intended: CATALOG_REPLICAS(2),
        overbuilt: CATALOG_REPLICAS(3),
    },
    'write-wall': {
        withoutConcept: [
            [],
            // A second Database with no rules: writes land in either one, so records split up
            [{ place: ServiceType.DATABASE, as: 'db2', at: [15, 9] }, { connect: [1, 'db2'] }],
            // Reads on one Database, every write on the other: one home per record, but no relief
            [
                { place: ServiceType.DATABASE, as: 'db2', at: [15, 9] },
                { rule: [1, 2], methods: GET_ONLY },
                { connect: [1, 'db2'], methods: WRITES },
            ],
        ],
        intended: WRITE_WALL_SPLIT,
        overbuilt: [
            { place: ServiceType.DATABASE, as: 'db2', at: [15, 9] },
            { place: ServiceType.DATABASE, as: 'db3', at: [10, 10] },
            { rule: [1, 2], methods: [], resources: ['orders', 'products'] },
            { connect: [1, 'db2'], resources: ['payments'] },
            { connect: [1, 'db3'], resources: ['users'] },
        ],
    },
    'lunch-rush': {
        withoutConcept: [[], LUNCH_STATIC(2)],
        intended: [{ settings: 1, value: { autoscale: true } }],
        overbuilt: LUNCH_STATIC(3),
    },
};

function firstPort(type: ServiceType, accepts: (d: PortDirection) => boolean): number {
    const index = getServiceConfig(type).ports.findIndex((p) => accepts(p.direction));
    if (index < 0) throw new Error(`Fixture: ${type} has no suitable port`);
    return index;
}

/** Apply fixture edits to a board, enforcing the same rules as the game (and the level's palette and limits) */
export function applyFixture(def: ChallengeDefinition, board: Board, serviceIds: string[], ops: FixtureOp[]): Board {
    let services = [...board.services];
    let connections = [...board.connections];
    const named = new Map<string, string>();
    const placed = new Map<ServiceType, number>();

    const resolve = (ref: Ref): string => {
        const id = typeof ref === 'number' ? serviceIds[ref] : named.get(ref);
        if (!id) throw new Error(`Fixture: unknown service ${ref}`);
        return id;
    };
    const typeOf = (id: string): ServiceType => {
        const svc = services.find((s) => s.id === id);
        if (!svc) throw new Error(`Fixture: missing service ${id}`);
        return svc.type;
    };
    const between = (from: Ref, to: Ref) => {
        const source = resolve(from);
        const target = resolve(to);
        const conn = connections.find((c) => c.source.serviceId === source && c.target.serviceId === target);
        if (!conn) throw new Error(`Fixture: no connection ${from} -> ${to}`);
        return conn;
    };
    const filterOf = (methods?: readonly RequestMethod[], resources?: readonly string[], weight = 100) =>
        methods || resources
            ? {
                  filter: {
                      methods: [...(methods ?? [])],
                      weight,
                      ...(resources ? { resources: [...resources] } : {}),
                  },
              }
            : {};

    for (const op of ops) {
        if ('place' in op) {
            if (!def.palette.includes(op.place)) throw new Error(`Fixture: ${def.id} palette has no ${op.place}`);
            const used = (placed.get(op.place) ?? 0) + 1;
            if (used > (def.limits?.[op.place] ?? Number.POSITIVE_INFINITY)) {
                throw new Error(`Fixture: ${def.id} has no ${op.place} left`);
            }
            if (!canPlaceOnBoard(services, GRID_CONFIG, op.place, op.at[0], op.at[1])) {
                throw new Error(`Fixture: cannot place ${op.place} at ${op.at}`);
            }
            placed.set(op.place, used);
            const id = createServiceId();
            named.set(op.as, id);
            services = [...services, { id, type: op.place, gridX: op.at[0], gridY: op.at[1] }];
        } else if ('connect' in op) {
            const sourceId = resolve(op.connect[0]);
            const targetId = resolve(op.connect[1]);
            const source = {
                serviceId: sourceId,
                portIndex: op.fromPort ?? firstPort(typeOf(sourceId), (d) => d !== PortDirection.INPUT),
            };
            const target = {
                serviceId: targetId,
                portIndex: firstPort(typeOf(targetId), (d) => d !== PortDirection.OUTPUT),
            };
            if (!canConnectOnBoard(services, connections, source, target)) {
                throw new Error(`Fixture: cannot connect ${op.connect[0]} -> ${op.connect[1]}`);
            }
            connections = [
                ...connections,
                { id: createConnectionId(), source, target, ...filterOf(op.methods, op.resources) },
            ];
        } else if ('disconnect' in op) {
            const conn = between(op.disconnect[0], op.disconnect[1]);
            connections = connections.filter((c) => c !== conn);
        } else if ('rule' in op) {
            const conn = between(op.rule[0], op.rule[1]);
            connections = connections.map((c) =>
                c === conn ? { ...c, ...filterOf(op.methods, op.resources, c.filter?.weight ?? 100) } : c,
            );
        } else {
            if (op.value.autoscale && !offersAutoscale(def)) throw new Error(`Fixture: ${def.id} has no autoscaling`);
            const id = resolve(op.settings);
            services = services.map((s) => (s.id === id ? { ...s, settings: { ...s.settings, ...op.value } } : s));
        }
    }
    return { services, connections };
}

/** Deploy a board for a level exactly as the game does, and score it */
export function deployLevel(
    def: ChallengeDefinition,
    ops: FixtureOp[] = [],
    seed = seedFromString(def.id),
): DeployResult {
    return deployLevelWithReport(def, ops, seed).result;
}

/** `deployLevel`, plus the board it ran and the run report the results dialog diagnoses */
export function deployLevelWithReport(
    def: ChallengeDefinition,
    ops: FixtureOp[] = [],
    seed = seedFromString(def.id),
): { result: DeployResult; report: RunReport; board: Board } {
    const setup = buildChallengeSetup(def);
    const board = applyFixture(def, setup.board, setup.serviceIds, ops);
    const sim = new Simulation(seed);
    sim.setTraffic(setup.traffic);
    sim.startRun(setup.outages);
    const stepMs = 1000 / 60;
    for (let i = 0; i < 60 * 120; i++) {
        sim.step(board, stepMs);
        const run = sim.runState();
        if (run?.finished && run.summary && run.report) {
            return { result: scoreDeploy(def, board, run.summary), report: run.report, board };
        }
    }
    throw new Error(`Deploy of ${def.id} did not finish`);
}

export function levelDefinition(id: string): ChallengeDefinition {
    const def = CHALLENGE_DEFINITIONS.find((d) => d.id === id);
    if (!def) throw new Error(`Unknown level ${id}`);
    return def;
}
