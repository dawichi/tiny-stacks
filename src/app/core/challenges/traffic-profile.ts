import { RequestMethod, type TrafficEntry } from '../game/sim-types';
import { type ChallengeTraffic, SLO_VALUES, type SloMs } from './challenge.model';
import { phase } from './challenge-conditions';

/**
 * Traffic described by a few numbers, shared by the daily deploy and custom levels: a shop with
 * product and user reads, orders that can wait, payments that cannot, and optional scrapers.
 */
export interface TrafficProfile {
    /** Requests per second at the peak */
    peak: number;
    /** Share of real (non-bot) requests that are reads */
    readShare: number;
    /** Distinct popular products: 40 (a small Cache holds them), 200 (medium) or 1000 (large) */
    productKeys: ProductKeys;
    /** Share of writes that are payments, which need a confirmed answer */
    paymentShare: number;
    /** Share of all traffic that is scrapers (0: none) */
    botShare: number;
}

export type ProductKeys = 40 | 200 | 1000;
export const PRODUCT_KEYS: readonly ProductKeys[] = [40, 200, 1000];

/** When a scripted crash hits: inside the peak, long enough to matter */
export const PEAK_OUTAGE = { atMs: 12000, durationMs: 4000 } as const;

const { GET, POST } = RequestMethod;

export function profileDistribution(t: TrafficProfile): TrafficEntry[] {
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

/** The scripted run: a quiet warm-up, the peak, and a cool-down, at about a third of the peak off-peak */
export function profileTraffic(t: TrafficProfile, originIndex: number): ChallengeTraffic {
    const offPeak = Math.round(t.peak * 0.35);
    return {
        originIndex,
        pattern: {
            requestsPerSecond: offPeak,
            distribution: profileDistribution(t),
            phases: [phase('Warm-up', 6, offPeak), phase('Peak', 14, t.peak), phase('Cool-down', 8, offPeak)],
        },
    };
}

/** Sentences describing the traffic for a briefing. `lead` starts the first one ("Today's traffic"). */
export function describeTraffic(t: TrafficProfile, lead: string): string[] {
    const spread =
        t.productKeys === 40
            ? 'a handful of popular products'
            : t.productKeys === 200
              ? 'a couple of hundred popular products'
              : 'about a thousand products';
    const parts = [
        `${lead} peaks at ${t.peak} requests per second, and ${Math.round(t.readShare * 100)}% of real requests are reads across ${spread}.`,
        t.paymentShare > 0
            ? 'Orders can wait in a queue, but payments need a confirmed answer.'
            : 'Orders can wait in a queue.',
    ];
    if (t.botShare > 0) parts.push(`Scrapers make up ${Math.round(t.botShare * 100)}% of the traffic.`);
    return parts;
}

// ── Calibration ──────────────────────────────────────────────────────

/** A reference run's P95 must stay this far under the SLO it sets */
const SLO_SLACK = 0.85;
/** The budget leaves this much room over a reference run's cost */
const BUDGET_SLACK = 1.15;

/** The tightest SLO a reference run meets with room to spare, if any */
export function calibratedSlo(p95: number): SloMs | undefined {
    return SLO_VALUES.find((value) => p95 <= value * SLO_SLACK);
}

/** A budget over a reference run's cost, rounded up to $5 */
export function calibratedBudget(cost: number): number {
    return Math.ceil((cost * BUDGET_SLACK) / 5) * 5;
}
