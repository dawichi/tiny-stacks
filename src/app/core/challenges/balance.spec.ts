import { BALANCE_MARGINS, evaluateLevel, type LevelBalance, ROBUSTNESS_SEEDS } from './balance';
import { type Concept, SLO_VALUES } from './challenge.model';
import { CHALLENGE_DEFINITIONS, CHAPTERS, SERVICE_CONCEPTS } from './challenge-definitions';
import { LEVEL_FIXTURES } from './challenge-fixtures';

/**
 * The balance harness (ADR 0001). Every level must be fair, need its lesson, and reward the
 * cheapest correct design; the level set must introduce concepts in order.
 */

const levels = new Map<string, LevelBalance>();
function balanceOf(id: string): LevelBalance {
    let level = levels.get(id);
    if (!level) {
        const def = CHALLENGE_DEFINITIONS.find((d) => d.id === id);
        if (!def) throw new Error(`Unknown level ${id}`);
        level = evaluateLevel(def);
        levels.set(id, level);
    }
    return level;
}

describe('Challenge balance', () => {
    for (const def of CHALLENGE_DEFINITIONS) {
        describe(def.name, () => {
            it('starts on a board that does not meet the SLO', () => {
                expect(balanceOf(def.id).naive.stars).toBeLessThanOrEqual(1);
            });

            it('cannot meet the SLO without its lesson', () => {
                const { withoutConcept } = balanceOf(def.id);
                expect(withoutConcept.length).toBeGreaterThan(0);
                for (const result of withoutConcept) expect(result.stars).toBeLessThanOrEqual(1);
            });

            it('awards three stars to the intended board, with margin', () => {
                const { intended } = balanceOf(def.id);
                expect(intended.requirementsPassed).toBe(true);
                expect(intended.stars).toBe(3);
                expect(intended.summary.errorRate).toBeLessThanOrEqual(BALANCE_MARGINS.errorRate);
                expect(intended.summary.p95Latency).toBeLessThanOrEqual(def.sloP95Ms * BALANCE_MARGINS.p95);
                expect(intended.summary.cost).toBeLessThanOrEqual(def.budget * BALANCE_MARGINS.cost);
            });

            it('awards three stars to the intended board on other seeds too', () => {
                expect(balanceOf(def.id).seedStars).toEqual(ROBUSTNESS_SEEDS.map(() => 3));
            });

            it('keeps the overbuilt board within the SLO but over budget', () => {
                const { overbuilt } = balanceOf(def.id);
                expect(overbuilt.stars).toBe(2);
                expect(overbuilt.summary.cost).toBeGreaterThan(def.budget);
            });
        });
    }
});

describe('Challenge progression', () => {
    it('has fixtures for every level and unique ids', () => {
        const ids = CHALLENGE_DEFINITIONS.map((d) => d.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) expect(LEVEL_FIXTURES[id]).toBeDefined();
    });

    it('walks through every chapter in order', () => {
        const chapters = CHALLENGE_DEFINITIONS.map((d) => d.chapter);
        expect(chapters).toEqual([...chapters].sort((a, b) => a - b));
        expect([...new Set(chapters)]).toEqual(CHAPTERS.map((c) => c.number));
    });

    it('introduces at most one concept per level, each only once, and uses only earlier concepts', () => {
        const taught = new Set<Concept>();
        for (const def of CHALLENGE_DEFINITIONS) {
            expect(def.teaches.length, def.id).toBeLessThanOrEqual(1);
            for (const concept of def.uses) expect(taught.has(concept), `${def.id} uses ${concept} early`).toBe(true);
            for (const concept of def.teaches) {
                expect(taught.has(concept), `${def.id} teaches ${concept} twice`).toBe(false);
                taught.add(concept);
            }
        }
    });

    it('only offers services whose concept has been introduced, and limits only the new one', () => {
        const taught = new Set<Concept>();
        for (const def of CHALLENGE_DEFINITIONS) {
            for (const concept of def.teaches) taught.add(concept);
            for (const type of def.palette) {
                const concept = SERVICE_CONCEPTS[type];
                expect(concept && taught.has(concept), `${def.id} offers ${type} early`).toBe(true);
            }
            for (const type of Object.keys(def.limits ?? {}) as (keyof typeof SERVICE_CONCEPTS)[]) {
                const concept = SERVICE_CONCEPTS[type];
                expect(concept !== undefined && def.teaches.includes(concept), `${def.id} limits ${type}`).toBe(true);
            }
        }
    });

    it('uses SLO targets from the fixed set', () => {
        for (const def of CHALLENGE_DEFINITIONS) expect(SLO_VALUES).toContain(def.sloP95Ms);
    });

    it('never makes a level cheaper or smaller than the one before it in the same chapter', () => {
        for (let i = 1; i < CHALLENGE_DEFINITIONS.length; i++) {
            const prev = CHALLENGE_DEFINITIONS[i - 1];
            const def = CHALLENGE_DEFINITIONS[i];
            if (!prev || !def || prev.chapter !== def.chapter) continue;
            expect(def.budget, def.id).toBeGreaterThanOrEqual(prev.budget);
        }
    });
});
