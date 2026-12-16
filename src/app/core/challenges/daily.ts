import { ServiceType } from '../game/service-types.config';
import { createRandom, seedFromString } from '../game/sim-random';
import { RequestMethod, type TrafficEntry } from '../game/sim-types';
import { type ChallengeDefinition, type Concept, SLO_VALUES, type SloMs } from './challenge.model';
import { metric, phase, requireMetric } from './challenge-conditions';
import { deployLevel, type FixtureOp } from './challenge-fixtures';

/**
 * The daily deploy: one generated level per calendar date, the same for every player.
 *
 * The date seeds the traffic (peak, read and write mix, how spread out the reads are, payments,
 * scrapers, a crash). A reference board is then built for that traffic and deployed, and the SLO and
 * budget are set from its result with some slack, so every daily has a known three-star answer.
 * Traffic the starting board already handles, or the reference cannot, is rerolled.
 */

export const DAILY_PREFIX = 'daily-';
/** The first daily. Older dates are not playable. */
export const DAILY_EPOCH = '2026-12-01';
/** The daily unlocks with a star on this level (the end of the core chapters) */
export const DAILY_UNLOCK_LEVEL = 'launch-day';
/** Daily results kept in progress, newest first */
export const DAILY_HISTORY = 30;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const BUDGET_SLACK = 1.15;
const SLO_SLACK = 0.85;
const MAX_ATTEMPTS = 12;

const { ORIGIN, REST_SERVICE: REST, DATABASE: DB, CACHE, MESSAGE_QUEUE: MQ, API_GATEWAY: GW } = ServiceType;
const LB = ServiceType.LOAD_BALANCER;
const { GET, POST } = RequestMethod;

/** Today's date in the player's time zone, as YYYY-MM-DD */
export function todayLocal(now: Date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function dailyId(date: string): string {
    return `${DAILY_PREFIX}${date}`;
}

export function isDailyId(id: string): boolean {
    return id.startsWith(DAILY_PREFIX);
}

/** The date of a daily id, if it is a real calendar date between the first daily and `today` */
export function dailyDateOf(id: string, today: string = todayLocal()): string | null {
    if (!isDailyId(id)) return null;
    const date = id.slice(DAILY_PREFIX.length);
    if (!DATE_PATTERN.test(date)) return null;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
    return date >= DAILY_EPOCH && date <= today ? date : null;
}

/** "Wednesday, December 16" */
export function dailyLabel(date: string): string {
    return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
    });
}

// ── Traffic ──────────────────────────────────────────────────────────

interface DailyTraffic {
    peak: number;
    /** Share of real (non-bot) requests that are reads */
    readShare: number;
    /** Distinct popular products: 40 (a small Cache holds them), 200 (medium) or 1000 (large) */
    productKeys: 40 | 200 | 1000;
    /** Share of writes that are payments, which need a confirmed answer */
    paymentShare: number;
    /** Share of all traffic that is scrapers (0: none) */
    botShare: number;
    /** A REST Service crashes during the peak */
    outage: boolean;
}

function rollTraffic(random: () => number): DailyTraffic {
    const between = (min: number, max: number) => min + random() * (max - min);
    const keys = [40, 200, 1000] as const;
    return {
        peak: Math.round(between(34, 58)),
        readShare: between(0.55, 0.85),
        productKeys: keys[Math.floor(random() * keys.length)] ?? 200,
        paymentShare: random() < 0.5 ? between(0.15, 0.35) : 0,
        botShare: random() < 0.35 ? between(0.2, 0.35) : 0,
        outage: random() < 0.35,
    };
}

function distribution(t: DailyTraffic): TrafficEntry[] {
    const real = 100 * (1 - t.botShare);
    const reads = real * t.readShare;
    const writes = real - reads;
    const entries: TrafficEntry[] = [
        { method: GET, resource: 'products', weight: reads * 0.7, keys: t.productKeys, skew: 1 },
        { method: GET, resource: 'users', weight: reads * 0.3, keys: 30 },
        { method: POST, resource: 'orders', weight: writes * (1 - t.paymentShare), keys: 1000, skew: 0 },
    ];
    if (t.paymentShare > 0) {
        entries.push({
            method: POST,
            resource: 'payments',
            weight: writes * t.paymentShare,
            keys: 1000,
            skew: 0,
            sync: true,
        });
    }
    if (t.botShare > 0) {
        entries.push({ method: GET, resource: 'products', weight: 100 * t.botShare, keys: 3000, skew: 0, bot: true });
    }
    return entries.map((e) => ({ ...e, weight: Math.round(e.weight * 10) / 10 }));
}

function briefing(t: DailyTraffic): string {
    const spread =
        t.productKeys === 40
            ? 'a handful of popular products'
            : t.productKeys === 200
              ? 'a couple of hundred popular products'
              : 'about a thousand products';
    const parts = [
        `Today's traffic peaks at ${t.peak} requests per second, and ${Math.round(t.readShare * 100)}% of real requests are reads across ${spread}.`,
        t.paymentShare > 0
            ? 'Orders can wait in a queue, but payments need a confirmed answer.'
            : 'Orders can wait in a queue.',
    ];
    if (t.botShare > 0) parts.push(`Scrapers make up ${Math.round(t.botShare * 100)}% of the traffic.`);
    if (t.outage) parts.push('One REST Service crashes for a few seconds during the peak.');
    parts.push('The SLO and budget come from a reference design, with some slack. Beat it.');
    return parts.join(' ');
}

// ── Reference board ──────────────────────────────────────────────────

const CACHE_SIZE_FOR = { 40: 'small', 200: 'medium', 1000: 'large' } as const;

/** A board that handles the traffic, built from the same moves the levels teach */
function referenceBoard(t: DailyTraffic, restCount: 1 | 2): { ops: FixtureOp[]; uses: Concept[] } {
    const uses = new Set<Concept>(['cache', 'path-rules', 'async-writes']);
    const ops: FixtureOp[] = [{ disconnect: [0, 1] }, { disconnect: [1, 2] }];
    let entry: number | string = 0;
    if (t.botShare > 0) {
        ops.push({ place: GW, as: 'gw', at: [3, 6] }, { connect: [0, 'gw'] });
        entry = 'gw';
        uses.add('gateway-auth');
    }
    const backends: (number | string)[] = [1];
    if (restCount === 2) {
        ops.push({ place: REST, as: 'rest2', at: [9, 10] });
        backends.push('rest2');
        uses.add('scale-out');
    }
    if (restCount === 2 && t.outage) {
        ops.push(
            { place: LB, as: 'lb', at: [6, 6] },
            { connect: [entry, 'lb'] },
            { connect: ['lb', 1], fromPort: 1 },
            { connect: ['lb', 'rest2'], fromPort: 2 },
        );
        uses.add('load-balancing');
    } else {
        for (const backend of backends) ops.push({ connect: [entry, backend] });
    }

    ops.push(
        { place: CACHE, as: 'cache', at: [13, 2] },
        { settings: 'cache', value: { cacheSize: CACHE_SIZE_FOR[t.productKeys] } },
        { connect: ['cache', 2] },
        { place: MQ, as: 'mq', at: [13, 9] },
        { connect: ['mq', 2] },
    );
    if (t.productKeys !== 40) uses.add('cache-sizing');
    for (const backend of backends) {
        ops.push(
            { connect: [backend, 'cache'], resources: ['products', 'users'] },
            { connect: [backend, 'mq'], resources: ['orders'] },
        );
        if (t.paymentShare > 0) ops.push({ connect: [backend, 2], resources: ['payments'] });
    }
    return { ops, uses: [...uses] };
}

// ── Generation ───────────────────────────────────────────────────────

function definitionFor(
    date: string,
    t: DailyTraffic,
    slo: SloMs,
    budget: number,
    uses: Concept[],
): ChallengeDefinition {
    const offPeak = Math.round(t.peak * 0.35);
    return {
        id: dailyId(date),
        name: 'Daily deploy',
        chapter: 0,
        description: `${dailyLabel(date)}. A new system to scale every day, the same for everyone.`,
        briefing: briefing(t),
        teaches: [],
        uses,
        services: [
            { type: ORIGIN, gridX: 0, gridY: 6 },
            { type: REST, gridX: 9, gridY: 2 },
            { type: DB, gridX: 17, gridY: 5 },
        ],
        connections: [
            { sourceIndex: 0, sourcePortIndex: 0, targetIndex: 1, targetPortIndex: 0 },
            { sourceIndex: 1, sourcePortIndex: 1, targetIndex: 2, targetPortIndex: 0 },
        ],
        traffic: [
            {
                originIndex: 0,
                pattern: {
                    requestsPerSecond: offPeak,
                    distribution: distribution(t),
                    phases: [phase('Warm-up', 6, offPeak), phase('Peak', 14, t.peak), phase('Cool-down', 8, offPeak)],
                },
            },
        ],
        ...(t.outage ? { outages: [{ serviceIndex: 1, atMs: 12000, durationMs: 4000 }] } : {}),
        palette: [CACHE, REST, LB, MQ, GW],
        requirements: [requireMetric('No acknowledged write is lost', metric('lostWrites', '==', 0))],
        sloP95Ms: slo,
        budget,
    };
}

interface GeneratedDaily {
    def: ChallengeDefinition;
    /** Edits that turn the starting board into the reference board the SLO and budget came from */
    reference: FixtureOp[];
}

const generated = new Map<string, GeneratedDaily>();

/**
 * The daily level for a date (YYYY-MM-DD). Deterministic: every player gets the same level. Runs a few
 * deploys to calibrate, so the result is cached per date.
 */
export function generateDaily(date: string): ChallengeDefinition {
    return dailyFor(date).def;
}

/** The reference board's edits for a daily: it earns three stars by construction */
export function dailyReference(date: string): FixtureOp[] {
    return dailyFor(date).reference;
}

function dailyFor(date: string): GeneratedDaily {
    const cached = generated.get(date);
    if (cached) return cached;
    const random = createRandom(seedFromString(`daily:${date}`));
    let fallback: GeneratedDaily | null = null;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const traffic = rollTraffic(random);
        const draft = definitionFor(date, traffic, 1500, Number.POSITIVE_INFINITY, []);
        for (const restCount of [1, 2] as const) {
            if (traffic.outage && restCount === 1) continue;
            const { ops, uses } = referenceBoard(traffic, restCount);
            const reference = deployLevel(draft, ops).summary;
            if (reference.errorRate > 0.5) continue;
            const slo = SLO_VALUES.find((value) => reference.p95Latency <= value * SLO_SLACK);
            if (slo === undefined) continue;
            const budget = Math.ceil((reference.cost * BUDGET_SLACK) / 5) * 5;
            const daily = { def: definitionFor(date, traffic, slo, budget, uses), reference: ops };
            fallback ??= daily;
            if (deployLevel(daily.def).stars <= 1) {
                generated.set(date, daily);
                return daily;
            }
        }
    }
    // Every roll was too easy: keep the first solvable one rather than fail
    if (!fallback) throw new Error(`No daily could be generated for ${date}`);
    generated.set(date, fallback);
    return fallback;
}
