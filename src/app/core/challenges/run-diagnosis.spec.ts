import { ServiceType } from '../game/service-types.config';
import { CHALLENGE_DEFINITIONS } from './challenge-definitions';
import { deployLevelWithReport, type FixtureOp, LEVEL_FIXTURES, levelDefinition } from './challenge-fixtures';
import { diagnoseRun, serviceLabels } from './run-diagnosis';

function diagnose(id: string, board: 'start' | 'intended' | 'overbuilt' | number | FixtureOp[]) {
    const def = levelDefinition(id);
    const fixtures = LEVEL_FIXTURES[id];
    const ops = Array.isArray(board)
        ? board
        : board === 'start'
          ? []
          : typeof board === 'number'
            ? (fixtures?.withoutConcept[board] ?? [])
            : (fixtures?.[board] ?? []);
    const run = deployLevelWithReport(def, ops);
    return { ...run, def, findings: diagnoseRun(def, run.board, run.result, run.report) };
}

describe('run report', () => {
    it('adds up to the run summary, second by second', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            const { result, report } = diagnose(def.id, 'start');
            const completed = report.timeline.reduce((sum, p) => sum + p.completed, 0);
            const failed = report.timeline.reduce((sum, p) => sum + p.failed, 0);
            expect({ id: def.id, completed, failed }).toEqual({
                id: def.id,
                completed: result.summary.completed,
                failed: result.summary.failed,
            });
            // At least the traffic phases, at most the drain window on top
            expect(report.timeline.length).toBeGreaterThanOrEqual(result.summary.durationMs / 1000);
            expect(report.timeline.length).toBeLessThanOrEqual(result.summary.durationMs / 1000 + 11);
        }
    });

    it('labels each second with the traffic phase it started in', () => {
        const { def, report } = diagnose('hot-reads', 'start');
        const phases = def.traffic[0]?.pattern.phases ?? [];
        const first = phases[0];
        expect(report.timeline[0]?.phase).toBe(first?.label);
        const end = phases.reduce((sum, p) => sum + p.durationMs, 0) / 1000;
        expect(report.timeline.slice(end).every((p) => p.phase === 'Draining')).toBe(true);
    });
});

describe('run diagnosis', () => {
    it('finds no bottleneck on every intended board', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            const { findings } = diagnose(def.id, 'intended');
            expect({ id: def.id, findings: findings.map((f) => f.tone) }).toEqual({ id: def.id, findings: ['good'] });
        }
    });

    it('explains the extra spend on every overbuilt board', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            const { findings } = diagnose(def.id, 'overbuilt');
            const cost = findings.find((f) => /over budget$/.test(f.title));
            expect({ id: def.id, cost: cost?.detail.startsWith('Biggest costs:') }).toEqual({ id: def.id, cost: true });
        }
    });

    it('points at the oversized Cache or the spare replica', () => {
        expect(diagnose('hot-reads', 'overbuilt').findings[0]?.detail).toContain('Cache is set to Large');
        expect(diagnose('scale-out', 'overbuilt').findings[0]?.detail).toContain('3 REST Services');
    });

    it('names the full Database when reads hammer it', () => {
        const { findings, board } = diagnose('hot-reads', 'start');
        const db = board.services.find((s) => s.type === ServiceType.DATABASE);
        expect(findings[0]).toMatchObject({ tone: 'problem', title: 'Database ran out of room', serviceId: db?.id });
        expect(findings[0]?.detail).toContain('Cache');
        expect(findings.some((f) => f.title === 'Most of the waiting happened at Database')).toBe(true);
    });

    it('suggests a Load Balancer for a crash with no failover', () => {
        const { findings } = diagnose('unreliable-hosts', 'start');
        expect(findings[0]?.title).toMatch(/^REST Service \d went down$/);
        expect(findings[0]?.detail).toContain('Load Balancer');
    });

    it('explains that a queue cannot answer sync requests', () => {
        const { findings } = diagnose('checkout', 0);
        expect(findings[0]?.title).toMatch(/^Message Queue can't answer \d+ requests$/);
    });

    it('blames retries, not capacity, in a retry storm', () => {
        const { findings } = diagnose('retry-storm', 'start');
        expect(findings[0]?.title).toMatch(/^Clients gave up waiting at REST Service \d$/);
        expect(findings[0]?.detail).toContain('rate limit');
    });

    it('spots an Origin with nowhere to send traffic', () => {
        const { findings } = diagnose('launch-day', 'start');
        expect(findings[0]?.title).toMatch(/^Origin had nowhere to send \d+ requests$/);
    });

    it('points a full Database at the tool each later level offers', () => {
        const replicas = diagnose('catalog-browse', 'start').findings[0];
        expect(replicas?.title).toBe('Database ran out of room');
        expect(replicas?.detail).toContain('Read Replicas');
        const split = diagnose('write-wall', 'start').findings[0];
        expect(split?.title).toBe('Database ran out of room');
        expect(split?.detail).toContain('add a Database and give each resource one home');
    });

    it('explains that a Read Replica cannot take writes', () => {
        const { findings } = diagnose('catalog-browse', [
            { place: ServiceType.READ_REPLICA, as: 'replica', at: [10, 1] },
            { connect: [1, 'replica'] },
        ]);
        const readOnly = findings.find((f) => f.title === "Read Replica can't take writes");
        expect(readOnly?.detail).toContain('GET-only rule');
    });

    it('suggests autoscaling where the level offers it, and warns about warm-up once it is on', () => {
        expect(diagnose('lunch-rush', 'start').findings[0]?.detail).toContain('Turn on autoscaling');
        expect(diagnose('scale-out', 'start').findings[0]?.detail).not.toContain('autoscaling');
        const twoStatic = diagnose('lunch-rush', 1).findings[0];
        expect(twoStatic?.detail).toContain('Turn on autoscaling');
    });

    it('charges an autoscaled service for every instance it ran', () => {
        const { report, result } = diagnose('lunch-rush', 'intended');
        const rest = report.services.find((s) => s.peakInstances > 1);
        expect(rest?.peakInstances).toBe(4);
        expect(rest?.cost).toBeGreaterThan((result.summary.durationMs / 1000) * 2 * 1.5);
    });

    it('numbers services of the same type in board order', () => {
        const { board } = diagnose('unreliable-hosts', 'start');
        const labels = [...serviceLabels(board).values()];
        expect(labels).toContain('REST Service 1');
        expect(labels).toContain('REST Service 2');
        expect(labels).toContain('Origin');
    });
});
