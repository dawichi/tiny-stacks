import type { ChallengeDefinition, DeployResult } from './challenge.model';
import { CHAPTERS } from './challenge-definitions';
import { deployLevel, LEVEL_FIXTURES } from './challenge-fixtures';

/** Seeds besides the level's own that the intended board must also earn three stars on */
export const ROBUSTNESS_SEEDS = [11, 23, 37, 41, 59];

/** Margins the intended board must keep, so small engine changes don't flip a level */
export const BALANCE_MARGINS = {
    /** Intended cost must stay at or under this fraction of the budget */
    cost: 0.95,
    /** Intended P95 must stay at or under this fraction of the SLO */
    p95: 0.9,
    /** Intended error rate must stay at or under this (%) */
    errorRate: 0.5,
};

export interface LevelBalance {
    def: ChallengeDefinition;
    naive: DeployResult;
    withoutConcept: DeployResult[];
    intended: DeployResult;
    overbuilt: DeployResult;
    /** Stars the intended board earns on each robustness seed */
    seedStars: number[];
}

export function evaluateLevel(def: ChallengeDefinition): LevelBalance {
    const fixtures = LEVEL_FIXTURES[def.id];
    if (!fixtures) throw new Error(`No balance fixtures for ${def.id}`);
    return {
        def,
        naive: deployLevel(def),
        withoutConcept: fixtures.withoutConcept.map((ops) => deployLevel(def, ops)),
        intended: deployLevel(def, fixtures.intended),
        overbuilt: deployLevel(def, fixtures.overbuilt),
        seedStars: ROBUSTNESS_SEEDS.map((seed) => deployLevel(def, fixtures.intended, seed).stars),
    };
}

function cell(result: DeployResult): string {
    const s = result.summary;
    const failed = result.requirements.filter((r) => !r.passed).length;
    const req = failed > 0 ? `, ${failed} req. failed` : '';
    return `${result.stars}★ · ${s.errorRate.toFixed(1)}% · ${Math.round(s.p95Latency)} ms · $${Math.round(s.cost)}${req}`;
}

/** Markdown table of every level's balance, for `docs/gameplay/challenges.md` */
export function balanceReport(levels: LevelBalance[]): string {
    const lines = [
        '| Level | Teaches | SLO | Budget | Starting board | Best without the lesson | Intended | Overbuilt | Budget headroom |',
        '|-------|---------|-----|--------|----------------|-------------------------|----------|-----------|-----------------|',
    ];
    let chapter = 0;
    for (const level of levels) {
        const { def } = level;
        if (def.chapter !== chapter) {
            chapter = def.chapter;
            const name = CHAPTERS.find((c) => c.number === chapter)?.name ?? '';
            lines.push(`| **${chapter}. ${name}** | | | | | | | | |`);
        }
        const best = [...level.withoutConcept].sort(
            (a, b) => b.stars - a.stars || a.summary.errorRate - b.summary.errorRate,
        )[0];
        const headroom = Math.round((1 - level.intended.summary.cost / def.budget) * 100);
        lines.push(
            `| ${def.name} | ${def.teaches.join(', ') || 'combination'} | ${def.sloP95Ms} ms | $${def.budget} | ${cell(level.naive)} | ${best ? cell(best) : 'n/a'} | ${cell(level.intended)} | ${cell(level.overbuilt)} | ${headroom}% |`,
        );
    }
    return lines.join('\n');
}
