import type { FailureCause, RunReport, RunSummary, RunTimelinePoint, ServiceRunStats, SimMetrics } from './sim-types';

const LATENCY_SAMPLE_SIZE = 200;
const RATE_WINDOW_MS = 3000;

export function percentile(values: readonly number[], p: number): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index] ?? 0;
}

function mean(values: readonly number[]): number {
    return values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : 0;
}

/**
 * Live metrics: cumulative counters plus rolling windows, all on simulated time.
 */
export class MetricsCollector {
    private completed = 0;
    private failed = 0;
    private latencies: number[] = [];
    private completionTimes: number[] = [];
    private failureTimes: number[] = [];
    private costSamples: { t: number; amount: number }[] = [];

    asyncRetries = 0;
    asyncDropped = 0;
    botsBlocked = 0;
    rateLimited = 0;

    reset(): void {
        this.completed = 0;
        this.failed = 0;
        this.latencies = [];
        this.completionTimes = [];
        this.failureTimes = [];
        this.costSamples = [];
        this.asyncRetries = 0;
        this.asyncDropped = 0;
        this.botsBlocked = 0;
        this.rateLimited = 0;
    }

    recordCompletion(now: number, latency: number): void {
        this.completed++;
        this.completionTimes.push(now);
        this.latencies.push(latency);
        if (this.latencies.length > LATENCY_SAMPLE_SIZE) this.latencies.shift();
    }

    recordFailure(now: number): void {
        this.failed++;
        this.failureTimes.push(now);
    }

    recordCost(now: number, amount: number): void {
        if (amount > 0) this.costSamples.push({ t: now, amount });
    }

    /** Drop samples that fell out of the rolling window */
    prune(now: number): void {
        const cutoff = now - RATE_WINDOW_MS;
        while (this.completionTimes[0] !== undefined && this.completionTimes[0] <= cutoff) this.completionTimes.shift();
        while (this.failureTimes[0] !== undefined && this.failureTimes[0] <= cutoff) this.failureTimes.shift();
        while (this.costSamples[0] !== undefined && this.costSamples[0].t <= cutoff) this.costSamples.shift();
    }

    snapshot(activeRequests: number, asyncPending: number): SimMetrics {
        const recentOk = this.completionTimes.length;
        const recentFailed = this.failureTimes.length;
        const recentTotal = recentOk + recentFailed;
        const windowSeconds = RATE_WINDOW_MS / 1000;
        return {
            totalCompleted: this.completed,
            totalFailed: this.failed,
            activeRequests,
            avgLatency: mean(this.latencies),
            p95Latency: percentile(this.latencies, 95),
            throughput: recentOk / windowSeconds,
            errorRate: recentTotal > 0 ? (recentFailed / recentTotal) * 100 : 0,
            costPerSecond: this.costSamples.reduce((sum, s) => sum + s.amount, 0) / windowSeconds,
            asyncPending,
            asyncRetries: this.asyncRetries,
            asyncDropped: this.asyncDropped,
            botsBlocked: this.botsBlocked,
            rateLimited: this.rateLimited,
        };
    }
}

/** Length of one point of a run's timeline (ms) */
export const TIMELINE_STEP_MS = 1000;

interface TimelineBucket {
    completed: number;
    failed: number;
    latencies: number[];
    phase: string;
}

interface ServiceAccumulator {
    failures: Partial<Record<FailureCause, number>>;
    requestTimeMs: number;
    peakLoad: number;
    busyWorkerMs: number;
    /** Workers available, summed over the traffic window (capacity changes when a service autoscales) */
    workerMs: number;
    cost: number;
    peakInstances: number;
}

/**
 * Metrics for a single deploy run (no windows: everything since the run started),
 * plus the per-second timeline and per-service details the results report shows.
 */
export class RunCollector {
    completed = 0;
    failed = 0;
    cost = 0;
    dbOperations = 0;
    lostWrites = 0;
    botsBlocked = 0;
    private latencies: number[] = [];
    private writeLags: number[] = [];
    private readonly buckets: TimelineBucket[] = [];
    private readonly services = new Map<string, ServiceAccumulator>();
    /** Run time of the current step, so records land in the right second */
    private elapsedMs = 0;

    /** Called at the start of every step with the run time and its traffic phase */
    beginStep(elapsedMs: number, phase: string): void {
        this.elapsedMs = elapsedMs;
        this.bucket().phase ||= phase;
    }

    /** A queued write reached the end of its path `lagMs` after the queue acknowledged it */
    recordWriteLanded(lagMs: number): void {
        this.writeLags.push(lagMs);
    }

    recordCompletion(latency: number): void {
        this.completed++;
        this.latencies.push(latency);
        const bucket = this.bucket();
        bucket.completed++;
        bucket.latencies.push(latency);
    }

    recordFailure(): void {
        this.failed++;
        this.bucket().failed++;
    }

    /** A client attempt failed at a service (retried or not) */
    recordAttemptFailure(serviceId: string, cause: FailureCause): void {
        const stats = this.serviceStats(serviceId);
        stats.failures[cause] = (stats.failures[cause] ?? 0) + 1;
    }

    /**
     * One step's load at a service: `requestMs` of client time spent there, `load` the share of queue
     * and workers in use, `busyWorkers` of `workers` processing, across `instances`.
     */
    recordServiceLoad(
        serviceId: string,
        requestMs: number,
        load: number,
        busyWorkers: number,
        workers: number,
        dt: number,
        instances = 1,
    ): void {
        const stats = this.serviceStats(serviceId);
        stats.requestTimeMs += requestMs;
        stats.peakLoad = Math.max(stats.peakLoad, load);
        stats.busyWorkerMs += busyWorkers * dt;
        stats.workerMs += workers * dt;
        stats.peakInstances = Math.max(stats.peakInstances, instances);
    }

    /** Running cost of one service during the traffic window (Database operations are counted apart) */
    recordServiceCost(serviceId: string, amount: number): void {
        this.serviceStats(serviceId).cost += amount;
    }

    summarize(durationMs: number): RunSummary {
        const total = this.completed + this.failed;
        return {
            durationMs,
            completed: this.completed,
            failed: this.failed,
            errorRate: total > 0 ? (this.failed / total) * 100 : 0,
            avgLatency: mean(this.latencies),
            p95Latency: percentile(this.latencies, 95),
            throughput: durationMs > 0 ? this.completed / (durationMs / 1000) : 0,
            cost: this.cost,
            dbOperations: this.dbOperations,
            lostWrites: this.lostWrites,
            writeLagP95: percentile(this.writeLags, 95),
            botsBlocked: this.botsBlocked,
        };
    }

    /** Timeline and per-service details. `serviceIds` sets the order (board order); services never touched are left out. */
    report(serviceIds: readonly string[]): RunReport {
        const timeline: RunTimelinePoint[] = this.buckets.map((bucket, i) => ({
            atMs: i * TIMELINE_STEP_MS,
            completed: bucket.completed,
            failed: bucket.failed,
            p95Latency: percentile(bucket.latencies, 95),
            phase: bucket.phase,
        }));
        const services: ServiceRunStats[] = [];
        for (const serviceId of serviceIds) {
            const stats = this.services.get(serviceId);
            if (!stats) continue;
            services.push({
                serviceId,
                failures: { ...stats.failures },
                requestTimeMs: stats.requestTimeMs,
                peakLoad: stats.peakLoad,
                utilization: stats.workerMs > 0 ? stats.busyWorkerMs / stats.workerMs : 0,
                cost: stats.cost,
                peakInstances: stats.peakInstances,
            });
        }
        return { timeline, services };
    }

    private bucket(): TimelineBucket {
        const index = Math.max(0, Math.floor(this.elapsedMs / TIMELINE_STEP_MS));
        while (this.buckets.length <= index) this.buckets.push({ completed: 0, failed: 0, latencies: [], phase: '' });
        return this.buckets[index] as TimelineBucket;
    }

    private serviceStats(serviceId: string): ServiceAccumulator {
        let stats = this.services.get(serviceId);
        if (!stats) {
            stats = {
                failures: {},
                requestTimeMs: 0,
                peakLoad: 0,
                busyWorkerMs: 0,
                workerMs: 0,
                cost: 0,
                peakInstances: 1,
            };
            this.services.set(serviceId, stats);
        }
        return stats;
    }
}
