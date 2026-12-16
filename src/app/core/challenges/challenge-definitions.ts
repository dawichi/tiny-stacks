import { ServiceType } from '../game/service-types.config';
import { RequestMethod } from '../game/sim-types';
import type { ChallengeDefinition, Chapter, Concept } from './challenge.model';
import { metric, onlyInto, partitioned, phase, requireMetric, requireTopology } from './challenge-conditions';

const { ORIGIN, API_GATEWAY: GW, REST_SERVICE: REST, DATABASE: DB, CACHE, MESSAGE_QUEUE: MQ } = ServiceType;
const LB = ServiceType.LOAD_BALANCER;
const { GET, POST, PUT } = RequestMethod;
const REPLICA = ServiceType.READ_REPLICA;

/**
 * Chapters group levels by theme. The progression rules (one new concept per level, concepts only used
 * after they are introduced, fixed SLO values) are checked by `balance.spec.ts`.
 */
export const CHAPTERS: Chapter[] = [
    { number: 1, name: 'Find the bottleneck' },
    { number: 2, name: 'Scale and survive' },
    { number: 3, name: 'Writes' },
    { number: 4, name: 'The edge' },
    { number: 5, name: 'Failure under pressure' },
    { number: 6, name: 'Launch' },
    { number: 7, name: 'Data at scale' },
    { number: 8, name: 'Elastic capacity' },
];

/** Player-facing names for concepts (briefing "New:" badge) */
export const CONCEPT_LABELS: Record<Concept, string> = {
    cache: 'Cache',
    'cache-sizing': 'Cache size and hit rate',
    'scale-out': 'Scaling out',
    'load-balancing': 'Load Balancer',
    'async-writes': 'Message Queue and route rules',
    'gateway-auth': 'API Gateway authentication',
    'path-rules': 'Path rules',
    'rate-limiting': 'Timeouts, retries and rate limiting',
    'read-replicas': 'Read Replicas',
    sharding: 'Splitting writes across Databases',
    autoscaling: 'Autoscaling',
};

/** The concept that first puts each placeable service type in the palette */
export const SERVICE_CONCEPTS: Partial<Record<ServiceType, Concept>> = {
    [CACHE]: 'cache',
    [REST]: 'scale-out',
    [LB]: 'load-balancing',
    [MQ]: 'async-writes',
    [GW]: 'gateway-auth',
    [ServiceType.READ_REPLICA]: 'read-replicas',
    [DB]: 'sharding',
};

/** Requirement shared by every level with a Message Queue lesson */
const NO_LOST_WRITES = requireMetric('No acknowledged write is lost', metric('lostWrites', '==', 0));

/**
 * All challenge definitions. Pure data, no logic.
 *
 * Star rules are the same in every level (see `starTiers`): ★1 errors < 5%, ★2 errors < 1% and P95 under
 * `sloP95Ms`, ★3 the same within `budget`. Requirements must hold for any star.
 * Calibration numbers and the generated balance report live in `docs/gameplay/challenges.md`.
 *
 * Port indices reference (from service-types.config.ts):
 *   Origin:         [0] east OUTPUT
 *   API Gateway:    [0] west INPUT,  [1] east OUTPUT
 *   REST Service:   [0] west INPUT,  [1] east OUTPUT
 *   Database:       [0] north BIDIRECTIONAL
 *   Cache:          [0] west INPUT,  [1] east OUTPUT
 *   Message Queue:  [0] north INPUT, [1] south OUTPUT
 *   Load Balancer:  [0] west INPUT,  [1] east OUTPUT, [2] east OUTPUT
 *   Read Replica:   [0] west INPUT
 */
export const CHALLENGE_DEFINITIONS: ChallengeDefinition[] = [
    // ── Chapter 1: Find the bottleneck ───────────────────────────────
    {
        id: 'hot-reads',
        name: 'Hot Reads',
        chapter: 1,
        description: 'Monday morning peak. The Database is drowning in the same few reads.',
        briefing:
            'Your REST Service sends every request straight to the Database, which handles about 20 requests per second. ' +
            'At the morning peak traffic goes well past that, and most of it is the same few product and user pages. ' +
            'Put a Cache between them so repeat reads never reach the Database. Writes pass through the Cache and evict what they change.',
        teaches: ['cache'],
        uses: [],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 12,
                    distribution: [
                        { method: GET, resource: 'products', weight: 50, keys: 20 },
                        { method: GET, resource: 'users', weight: 30, keys: 15 },
                        { method: POST, resource: 'orders', weight: 12, keys: 1000, skew: 0 },
                        { method: PUT, resource: 'users', weight: 8, keys: 15 },
                    ],
                    phases: [phase('Warm-up', 8, 12), phase('Morning peak', 12, 30), phase('Cool-down', 6, 12)],
                },
            },
        ],
        palette: [CACHE],
        limits: { [CACHE]: 1 },
        requirements: [],
        sloP95Ms: 800,
        budget: 215,
    },
    {
        id: 'long-tail',
        name: 'Long Tail',
        chapter: 1,
        description: 'The catalog grew. The Cache is there, but it keeps forgetting.',
        briefing:
            'The catalog now has about two hundred popular pages and the Cache your team added only holds 50 keys. ' +
            'A few products are very popular and the rest are visited now and then, so a small Cache keeps evicting keys it will need again. ' +
            'Select the Cache to see its hit rate and pick a size. Bigger Caches hit more often but cost more: find the size that is enough.',
        teaches: ['cache-sizing'],
        uses: ['cache'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: CACHE, gridX: 9, gridY: 3, settings: { cacheSize: 'small' } },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 15,
                    distribution: [
                        { method: GET, resource: 'products', weight: 62, keys: 130, skew: 0.5 },
                        { method: GET, resource: 'users', weight: 28, keys: 60, skew: 0.5 },
                        { method: POST, resource: 'orders', weight: 10, keys: 1000, skew: 0 },
                    ],
                    phases: [phase('Warm-up', 8, 15), phase('Peak', 12, 38), phase('Cool-down', 6, 15)],
                },
            },
        ],
        palette: [CACHE],
        requirements: [],
        sloP95Ms: 800,
        budget: 255,
    },

    // ── Chapter 2: Scale and survive ─────────────────────────────────
    {
        id: 'scale-out',
        name: 'Scale Out',
        chapter: 2,
        description: 'Front page traffic. One backend is not enough any more.',
        briefing:
            'The Cache keeps the Database calm, but now the REST Service itself is the bottleneck: one instance handles about 40 requests per second, and the peak is well above that. ' +
            'Add a second REST Service and connect Origin to both. Origin splits requests at random between its connections, which is fine while both backends are healthy.',
        teaches: ['scale-out'],
        uses: ['cache'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 3 },
            { type: CACHE, gridX: 10, gridY: 6, settings: { cacheSize: 'medium' } },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 20,
                    distribution: [
                        { method: GET, resource: 'products', weight: 60, keys: 40 },
                        { method: GET, resource: 'users', weight: 28, keys: 30 },
                        { method: POST, resource: 'orders', weight: 12, keys: 1000, skew: 0 },
                    ],
                    phases: [phase('Warm-up', 6, 20), phase('Front page', 12, 60), phase('Cool-down', 6, 20)],
                },
            },
        ],
        palette: [CACHE, REST],
        requirements: [],
        sloP95Ms: 800,
        budget: 290,
    },
    {
        id: 'unreliable-hosts',
        name: 'Unreliable Hosts',
        chapter: 2,
        description: 'Both backends will crash during the deploy. Keep the site up anyway.',
        briefing:
            'Ops warned you: the hosts behind your REST Services are unstable today. During the deploy REST 1 goes down for a few seconds, and later REST 2 does too. ' +
            "Origin's random split keeps sending half the traffic to whichever backend is down. " +
            'A Load Balancer sends each request to the least busy backend, and when a backend fails a request it retries it on the other one and stops using the failed backend for a while.',
        teaches: ['load-balancing'],
        uses: ['scale-out', 'cache'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 7, gridY: 2 },
            { type: REST, gridX: 7, gridY: 10 },
            { type: CACHE, gridX: 11, gridY: 6, settings: { cacheSize: 'medium' } },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
            { sourceIndex: 3, sourcePortIndex: 1, targetIndex: 4, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 30,
                    distribution: [
                        { method: GET, resource: 'products', weight: 60, keys: 40 },
                        { method: GET, resource: 'users', weight: 28, keys: 30 },
                        { method: POST, resource: 'orders', weight: 12, keys: 1000, skew: 0 },
                    ],
                    phases: [phase('Steady traffic', 26, 30)],
                },
            },
        ],
        outages: [
            { serviceIndex: 1, atMs: 5000, durationMs: 6000 },
            { serviceIndex: 2, atMs: 16000, durationMs: 4000 },
        ],
        palette: [CACHE, REST, LB],
        limits: { [LB]: 1 },
        requirements: [],
        sloP95Ms: 800,
        budget: 330,
    },

    // ── Chapter 3: Writes ────────────────────────────────────────────
    {
        id: 'order-rush',
        name: 'Order Rush',
        chapter: 3,
        description: 'Holiday sale just went live. Orders are flooding in.',
        briefing:
            'The order rush has started and every POST and PUT waits on the Database, which also has to answer every read. ' +
            'A Message Queue acknowledges a write at once and feeds it to the Database at a pace it can handle. ' +
            'A queue can only promise "later", so a GET sent to it fails: use route rules on your connections so reads and writes take different paths. ' +
            'Every acknowledged order must reach the Database before the run ends.',
        teaches: ['async-writes'],
        uses: [],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 12,
                    distribution: [
                        { method: POST, resource: 'orders', weight: 50, keys: 1000, skew: 0 },
                        { method: PUT, resource: 'inventory', weight: 25, keys: 200 },
                        { method: GET, resource: 'products', weight: 18, keys: 30 },
                        { method: GET, resource: 'users', weight: 7, keys: 20 },
                    ],
                    phases: [phase('Warm-up', 8, 12), phase('Order rush', 10, 30), phase('Cool-down', 10, 10)],
                },
            },
        ],
        palette: [CACHE, REST, LB, MQ],
        limits: { [MQ]: 1 },
        requirements: [NO_LOST_WRITES],
        sloP95Ms: 800,
        budget: 265,
    },
    {
        id: 'flash-sale',
        name: 'Flash Sale',
        chapter: 3,
        description: 'Browsing and buying peak at the same time. A queue alone will not save you.',
        briefing:
            'A flash sale doubles both browsing and buying for ten seconds. ' +
            'A Message Queue smooths out bursts of writes, but it does not make the Database any faster: if the Database is busy answering reads, queued orders pile up and never get delivered. ' +
            'Use what you have learned to keep reads and writes from competing for the same Database capacity.',
        teaches: [],
        uses: ['cache', 'async-writes'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 16,
                    distribution: [
                        { method: GET, resource: 'products', weight: 28, keys: 40 },
                        { method: GET, resource: 'users', weight: 12, keys: 30 },
                        { method: POST, resource: 'orders', weight: 45, keys: 1000, skew: 0 },
                        { method: PUT, resource: 'inventory', weight: 15, keys: 200 },
                    ],
                    phases: [phase('Warm-up', 8, 16), phase('Flash sale', 10, 36), phase('Cool-down', 8, 16)],
                },
            },
        ],
        palette: [CACHE, REST, LB, MQ],
        requirements: [NO_LOST_WRITES],
        sloP95Ms: 800,
        budget: 275,
    },

    // ── Chapter 4: The edge ──────────────────────────────────────────
    {
        id: 'scrapers',
        name: 'Scrapers',
        chapter: 4,
        description: 'Bots are crawling the whole catalog. Real users are paying for it.',
        briefing:
            'A crowd of unauthenticated scrapers is crawling every product page (the grey packets). ' +
            'They miss the Cache, push popular keys out of it, and use REST capacity your users need. ' +
            'Scaling everything up would be expensive. An API Gateway authenticates requests at the edge and turns bots away before they cost anything. ' +
            'The security review also asks for a single entry point: every request must enter through the Gateway.',
        teaches: ['gateway-auth'],
        uses: ['cache'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 7, gridY: 5 },
            { type: CACHE, gridX: 11, gridY: 3, settings: { cacheSize: 'medium' } },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 20,
                    distribution: [
                        { method: GET, resource: 'products', weight: 35, keys: 60 },
                        { method: GET, resource: 'users', weight: 15, keys: 40 },
                        { method: POST, resource: 'orders', weight: 10, keys: 1000, skew: 0 },
                        { method: GET, resource: 'products', weight: 40, keys: 3000, skew: 0, bot: true },
                    ],
                    phases: [phase('Warm-up', 8, 20), phase('Crawl', 12, 50), phase('Cool-down', 6, 20)],
                },
            },
        ],
        palette: [CACHE, REST, LB, MQ, GW],
        limits: { [GW]: 1 },
        requirements: [requireTopology('All traffic enters via the Gateway', onlyInto(ORIGIN, GW))],
        sloP95Ms: 800,
        budget: 330,
    },
    {
        id: 'checkout',
        name: 'Checkout',
        chapter: 4,
        description: 'Orders can wait in a queue. Payments cannot.',
        briefing:
            'Checkout traffic peaks: orders can be acknowledged and stored later, but a payment needs a confirmed answer, so a Message Queue rejects it like a read. ' +
            'Route rules by method are not enough here, because orders and payments are both POSTs. ' +
            'Select a connection and use its path rule to choose which resources may take it: send orders to the queue and keep payments on a path that answers.',
        teaches: ['path-rules'],
        uses: ['cache', 'async-writes'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: GW, gridX: 3, gridY: 6 },
            { type: REST, gridX: 7, gridY: 5 },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 15,
                    distribution: [
                        { method: GET, resource: 'products', weight: 32, keys: 40 },
                        { method: GET, resource: 'users', weight: 13, keys: 30 },
                        { method: POST, resource: 'orders', weight: 45, keys: 1000, skew: 0 },
                        { method: POST, resource: 'payments', weight: 10, keys: 1000, skew: 0, sync: true },
                    ],
                    phases: [phase('Warm-up', 8, 15), phase('Checkout peak', 12, 38), phase('Cool-down', 8, 12)],
                },
            },
        ],
        palette: [CACHE, REST, LB, MQ, GW],
        requirements: [NO_LOST_WRITES],
        sloP95Ms: 800,
        budget: 375,
    },

    // ── Chapter 5: Failure under pressure ────────────────────────────
    {
        id: 'retry-storm',
        name: 'Retry Storm',
        chapter: 5,
        description: 'A TV ad sends a surge. Impatient clients retry, and retries make it worse.',
        briefing:
            'A TV ad sends a short, sharp surge of visitors. Clients give up on a request after 500 ms and retry it, up to three times. ' +
            'When the backends fall behind, timed-out requests keep using capacity nobody is waiting for, and every retry adds more load: the system can stay overloaded long after the surge. ' +
            'Select the Gateway and set a rate limit. Requests over the limit are rejected at once, cost nothing downstream, and their retries arrive later when there is room.',
        teaches: ['rate-limiting'],
        uses: ['gateway-auth', 'load-balancing', 'cache'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: GW, gridX: 3, gridY: 6 },
            { type: LB, gridX: 7, gridY: 6 },
            { type: REST, gridX: 10, gridY: 3 },
            { type: REST, gridX: 10, gridY: 9 },
            { type: CACHE, gridX: 13, gridY: 3, settings: { cacheSize: 'medium' } },
            { type: DB, gridX: 16, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 1, targetIndex: 3, targetPortIndex: 0 },
            { sourceIndex: 2, sourcePortIndex: 2, targetIndex: 4, targetPortIndex: 0 },
            { sourceIndex: 3, sourcePortIndex: 1, targetIndex: 5, targetPortIndex: 0 },
            { sourceIndex: 4, sourcePortIndex: 1, targetIndex: 5, targetPortIndex: 0 },
            { sourceIndex: 5, sourcePortIndex: 1, targetIndex: 6, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 45,
                    distribution: [
                        { method: GET, resource: 'products', weight: 65, keys: 40 },
                        { method: GET, resource: 'users', weight: 27, keys: 30 },
                        { method: POST, resource: 'orders', weight: 8, keys: 1000, skew: 0 },
                    ],
                    phases: [phase('Normal', 8, 45), phase('TV ad', 1.5, 125), phase('Aftermath', 20, 45)],
                    timeoutMs: 500,
                    retries: 3,
                    backoffMs: 400,
                },
            },
        ],
        palette: [CACHE, REST, LB, MQ, GW],
        requirements: [],
        sloP95Ms: 1500,
        budget: 460,
    },

    // ── Chapter 6: Launch ────────────────────────────────────────────
    {
        id: 'launch-day',
        name: 'Launch Day',
        chapter: 6,
        description: 'Greenfield launch. Everything you have learned, on one board.',
        briefing:
            'New product, launch day. You have an Origin, two REST Services, a Database and a budget. ' +
            'Expect everything at once: popular pages and a long tail, orders that can wait and payments that cannot, scrapers, impatient clients, and REST 1 crashing during the cool-down. ' +
            'Every request must enter through a Gateway and every acknowledged write must land. There is more than one good design.',
        teaches: [],
        uses: ['cache', 'cache-sizing', 'load-balancing', 'async-writes', 'gateway-auth', 'path-rules'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 9, gridY: 2 },
            { type: REST, gridX: 9, gridY: 10 },
            { type: DB, gridX: 17, gridY: 5 },
        ],
        connections: [],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 20,
                    distribution: [
                        { method: GET, resource: 'products', weight: 37, keys: 300, skew: 1 },
                        { method: GET, resource: 'users', weight: 13, keys: 100 },
                        { method: POST, resource: 'orders', weight: 15, keys: 1000, skew: 0 },
                        { method: POST, resource: 'payments', weight: 5, keys: 1000, skew: 0, sync: true },
                        { method: GET, resource: 'products', weight: 30, keys: 3000, skew: 0, bot: true },
                    ],
                    phases: [phase('Warm-up', 6, 20), phase('Launch', 12, 56), phase('Cool-down', 8, 20)],
                    timeoutMs: 1500,
                    retries: 1,
                    backoffMs: 500,
                },
            },
        ],
        outages: [{ serviceIndex: 1, atMs: 19000, durationMs: 4000 }],
        palette: [CACHE, REST, LB, MQ, GW],
        requirements: [requireTopology('All traffic enters via a Gateway', onlyInto(ORIGIN, GW)), NO_LOST_WRITES],
        sloP95Ms: 1000,
        budget: 470,
    },

    // ── Chapter 7: Data at scale ─────────────────────────────────────
    {
        id: 'catalog-browse',
        name: 'Catalog Browse',
        chapter: 7,
        description: 'Shoppers browse thousands of products. No two look at the same page for long.',
        briefing:
            'A sale catalog with thousands of products, and shoppers wander through all of them: reads are spread so thin that a Cache rarely holds the page someone asks for next. ' +
            'The Database handles about 20 requests per second, and reads alone go past that at the peak. ' +
            'A Read Replica is a read-only copy of the Database: it answers reads, and a write sent to it fails. ' +
            'Add replicas for the reads, with GET-only route rules, and keep writes going to the Database.',
        teaches: ['read-replicas'],
        uses: ['async-writes'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: DB, gridX: 15, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 14,
                    distribution: [
                        { method: GET, resource: 'products', weight: 78, keys: 4000, skew: 0.2 },
                        { method: GET, resource: 'users', weight: 10, keys: 2000, skew: 0.2 },
                        { method: POST, resource: 'orders', weight: 12, keys: 1000, skew: 0 },
                    ],
                    phases: [phase('Warm-up', 6, 14), phase('Browsing peak', 16, 34), phase('Cool-down', 6, 14)],
                },
            },
        ],
        palette: [CACHE, REPLICA],
        limits: { [REPLICA]: 3 },
        requirements: [],
        sloP95Ms: 1000,
        budget: 380,
    },
    {
        id: 'write-wall',
        name: 'Write Wall',
        chapter: 7,
        description: 'Payday. Orders, payments and profile updates all at once, and every one must be confirmed.',
        briefing:
            'Payday sale: almost everything is a write, and every write needs a confirmed answer, so a queue will not do. ' +
            'Caches and replicas only help reads; one Database takes about 20 writes per second, and the peak is well above that. ' +
            'Writes scale by splitting the data: add a second Database and give each resource one home. ' +
            'Path rules choose which resources take a connection. A record must live in exactly one Database, so a resource whose writes could land in both breaks the rule.',
        teaches: ['sharding'],
        uses: ['path-rules'],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 4, gridY: 5 },
            { type: DB, gridX: 15, gridY: 2 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 12,
                    distribution: [
                        { method: POST, resource: 'orders', weight: 42, keys: 1000, skew: 0, sync: true },
                        { method: POST, resource: 'payments', weight: 24, keys: 1000, skew: 0, sync: true },
                        { method: PUT, resource: 'users', weight: 22, keys: 500, skew: 0.5, sync: true },
                        { method: GET, resource: 'products', weight: 12, keys: 40 },
                    ],
                    phases: [phase('Warm-up', 6, 12), phase('Payday', 16, 32), phase('Cool-down', 6, 12)],
                },
            },
        ],
        palette: [CACHE, DB],
        limits: { [DB]: 2 },
        requirements: [
            requireTopology('Each record lives in one Database', partitioned('orders', 'payments', 'users')),
        ],
        sloP95Ms: 1000,
        budget: 400,
    },

    // ── Chapter 8: Elastic capacity ──────────────────────────────────
    {
        id: 'lunch-rush',
        name: 'Lunch Rush',
        chapter: 8,
        description: 'Quiet all morning, swamped at lunch, quiet again after.',
        briefing:
            'A food ordering app: a trickle of traffic most of the day, then everyone orders lunch at once. ' +
            'Enough REST Services for the rush sit idle the rest of the time, and you pay for every second they run. ' +
            'Select the REST Service and turn on autoscaling: it adds instances as it gets busy and removes them when it calms down. ' +
            'New instances bill from the moment they are asked for but take a few seconds to warm up, so the build-up before the rush matters.',
        teaches: ['autoscaling'],
        uses: [],
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 8, gridY: 5 },
        ],
        connections: [{ sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 }],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: 12,
                    distribution: [
                        { method: GET, resource: 'products', weight: 70, keys: 200 },
                        { method: POST, resource: 'orders', weight: 30, keys: 1000, skew: 0 },
                    ],
                    phases: [
                        phase('Morning', 20, 12),
                        phase('Lunch builds up', 6, 40),
                        phase('Lunch rush', 14, 100),
                        phase('Afternoon', 20, 12),
                    ],
                },
            },
        ],
        palette: [REST, LB],
        requirements: [],
        sloP95Ms: 500,
        budget: 335,
    },
];
