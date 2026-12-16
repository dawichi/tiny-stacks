import { TestBed } from '@angular/core/testing';
import { GameStateService } from '../game/game-state.service';
import { TICK_MS, TickEngineService } from '../game/tick-engine.service';
import { CHALLENGE_PROGRESS_VERSION, StorageKeys } from '../storage/storage.service';
import type { DeployResult } from './challenge.model';
import { ChallengeService } from './challenge.service';
import { CHALLENGE_DEFINITIONS } from './challenge-definitions';
import { deployLevel, LEVEL_FIXTURES } from './challenge-fixtures';
import { type FixtureBoard, loadFixtureBoard } from './challenge-test-helpers';

/**
 * The balance harness scores levels on a bare `Simulation`. These tests play the same boards through
 * the real app path (ChallengeService, GameStateService, TickEngineService) and check the player gets
 * exactly the score the harness promises, including after build-mode traffic and at every speed.
 */
describe('Challenge campaign through the app services', () => {
    let challenges: ChallengeService;
    let gameState: GameStateService;
    let tickEngine: TickEngineService;

    beforeEach(() => {
        localStorage.clear();
        TestBed.configureTestingModule({});
        challenges = TestBed.inject(ChallengeService);
        gameState = TestBed.inject(GameStateService);
        tickEngine = TestBed.inject(TickEngineService);
    });

    afterEach(() => {
        challenges.unloadChallenge();
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    function build(id: string, fixture: FixtureBoard): void {
        const def = challenges.getDefinition(id);
        if (!def) throw new Error(`Test setup: unknown level ${id}`);
        expect(challenges.activeChallenge()?.id).toBe(id);
        loadFixtureBoard(gameState, def, fixture);
    }

    /** Run baseline traffic the way the build phase does, so deploys start from a busy system */
    function buildPhase(ms: number): void {
        for (let t = 0; t < ms; t += TICK_MS) tickEngine.tickOnce(TICK_MS);
    }

    function deployAndWait(stepsPerTick = 1): DeployResult {
        challenges.deploy();
        expect(challenges.phase()).toBe('deploying');
        expect(gameState.editable()).toBe(false);
        for (let tick = 0; tick < 60 * 120 && challenges.phase() === 'deploying'; tick++) {
            for (let s = 0; s < stepsPerTick; s++) tickEngine.tickOnce(TICK_MS);
        }
        const result = challenges.lastResult();
        if (challenges.phase() !== 'results' || !result) throw new Error('Deploy did not finish');
        return result;
    }

    it('plays every level in order with the intended boards and unlocks each next level', () => {
        const ids = CHALLENGE_DEFINITIONS.map((d) => d.id);
        expect(ids).toHaveLength(13);

        for (const [index, id] of ids.entries()) {
            expect(challenges.isUnlocked(id)).toBe(true);
            const next = ids[index + 1];
            if (next) expect(challenges.isUnlocked(next)).toBe(false);

            expect(challenges.loadChallenge(id)).toBe(true);
            build(id, 'intended');
            buildPhase(3000);

            const result = deployAndWait();
            const def = challenges.getDefinition(id);
            if (!def) throw new Error('unreachable');
            const reference = deployLevel(def, LEVEL_FIXTURES[id]?.intended ?? []);

            expect({ id, stars: result.stars }).toEqual({ id, stars: 3 });
            expect(result.summary).toEqual(reference.summary);
            expect(challenges.progress()[id]?.starsEarned).toBe(3);
            if (next) expect(challenges.isUnlocked(next)).toBe(true);
        }

        const stored = JSON.parse(localStorage.getItem(StorageKeys.CHALLENGE_PROGRESS) ?? '{}');
        expect(stored.version).toBe(CHALLENGE_PROGRESS_VERSION);
        expect(Object.keys(stored.levels)).toHaveLength(ids.length);
    });

    it('scores every starting board the same as the harness (at most one star)', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            challenges.loadChallenge(def.id);
            build(def.id, 'start');
            const result = deployAndWait();
            expect({ id: def.id, summary: result.summary }).toEqual({ id: def.id, summary: deployLevel(def).summary });
            expect(result.stars).toBeLessThanOrEqual(1);
        }
    });

    it('gives the overbuilt board two stars in the app too', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            challenges.loadChallenge(def.id);
            build(def.id, 'overbuilt');
            const result = deployAndWait();
            expect({ id: def.id, stars: result.stars }).toEqual({ id: def.id, stars: 2 });
            expect(result.summary.cost).toBeGreaterThan(def.budget);
        }
    });

    it('gives identical results at 4x speed, after a long build phase, and on retry', () => {
        const id = 'unreliable-hosts';
        challenges.loadChallenge(id);
        build(id, 'intended');
        const first = deployAndWait(1);

        challenges.keepBuilding();
        expect(challenges.phase()).toBe('build');
        expect(gameState.editable()).toBe(true);
        buildPhase(15000);
        const fast = deployAndWait(4);

        expect(fast.summary).toEqual(first.summary);
        expect(fast.stars).toBe(first.stars);
    });

    it('keeps the personal best, board included, when a later run is worse', () => {
        const id = 'hot-reads';
        challenges.loadChallenge(id);
        build(id, 'intended');
        const good = deployAndWait();
        const best = challenges.progress()[id];
        expect(best?.bestBoard).toMatch(/^[A-Za-z0-9_-]+$/);

        challenges.loadChallenge(id);
        build(id, 'start');
        const bad = deployAndWait();
        expect(bad.stars).toBeLessThan(good.stars);

        expect(challenges.progress()[id]).toEqual({
            starsEarned: 3,
            bestP95: good.summary.p95Latency,
            bestErrorRate: good.summary.errorRate,
            bestCost: good.summary.cost,
            bestBoard: best?.bestBoard,
        });
    });

    it('replaces the personal best with a cheaper run at the same stars', () => {
        const id = 'hot-reads';
        challenges.loadChallenge(id);
        build(id, 'overbuilt');
        const pricey = deployAndWait();
        challenges.loadChallenge(id);
        build(id, 'intended');
        const cheap = deployAndWait();
        expect(cheap.stars).toBeGreaterThanOrEqual(pricey.stars);
        expect(cheap.summary.cost).toBeLessThan(pricey.summary.cost);
        expect(challenges.progress()[id]?.bestCost).toBe(cheap.summary.cost);
    });

    it('loads the personal-best board back, undoably, and it scores the same', () => {
        const id = 'scale-out';
        challenges.loadChallenge(id);
        build(id, 'intended');
        const first = deployAndWait();
        const code = challenges.bestBoardCode(id);
        if (!code) throw new Error('No personal best saved');

        challenges.loadChallenge(id);
        const startCount = gameState.services().length;
        expect(challenges.applyBoardCode(code, true)).toBeNull();
        expect(gameState.services().length).toBeGreaterThan(startCount);
        expect(gameState.lockedServiceIds().size).toBe(startCount);
        expect(deployAndWait().summary).toEqual(first.summary);

        challenges.loadChallenge(id);
        challenges.applyBoardCode(code, true);
        gameState.undo();
        expect(gameState.services().length).toBe(startCount);
    });

    it('refuses a board for another level, a broken code, and any board mid-deploy', () => {
        challenges.loadChallenge('scale-out');
        build('scale-out', 'intended');
        deployAndWait();
        const otherLevel = challenges.bestBoardCode('scale-out') ?? '';

        challenges.loadChallenge('hot-reads');
        const before = gameState.services();
        expect(challenges.applyBoardCode(otherLevel, true)).toBe('missingPreset');
        expect(challenges.applyBoardCode('broken!', true)).toBe('invalid');
        expect(gameState.services()).toBe(before);

        challenges.deploy();
        expect(challenges.applyBoardCode(otherLevel, true)).toBe('invalid');
    });

    it('fails a requirement even when the metrics are fine', () => {
        // Scrapers: the overbuilt answer without the Gateway entry rule is not allowed
        const id = 'scrapers';
        challenges.loadChallenge(id);
        build(id, 'start');
        const result = deployAndWait();
        expect(result.requirementsPassed).toBe(false);
        expect(result.stars).toBe(0);
        expect(result.requirements.some((r) => !r.passed)).toBe(true);
    });

    it('does not deploy twice or leave the board editable mid-run', () => {
        challenges.loadChallenge('hot-reads');
        challenges.deploy();
        const run = tickEngine.run();
        challenges.deploy();
        expect(tickEngine.run()).toBe(run);
        gameState.updateServiceSettings(gameState.services()[0]?.id ?? '', { cacheSize: 'large' });
        expect(gameState.services().some((s) => s.settings?.cacheSize === 'large')).toBe(false);
    });

    it('discards stored progress from the eight-level version', () => {
        TestBed.resetTestingModule();
        localStorage.setItem(StorageKeys.CHALLENGE_PROGRESS, JSON.stringify({ 'cache-layer': { starsEarned: 3 } }));
        TestBed.configureTestingModule({});
        const fresh = TestBed.inject(ChallengeService);
        expect(fresh.progress()).toEqual({});
        expect(fresh.isUnlocked(CHALLENGE_DEFINITIONS[1]?.id ?? '')).toBe(false);
    });
});
