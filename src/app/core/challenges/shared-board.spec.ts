import type { Board } from '../game/game-state.service';
import { ServiceType } from '../game/service-types.config';
import { seedFromString } from '../game/sim-random';
import { Simulation } from '../game/simulation';
import { decodeBoard, encodeBoard } from '../sharing/board-link';
import type { ChallengeDefinition } from './challenge.model';
import { CHALLENGE_DEFINITIONS } from './challenge-definitions';
import { buildChallengeSetup, isBetterRun, scoreDeploy } from './challenge-evaluation';
import { applyFixture, deployLevel, LEVEL_FIXTURES, levelDefinition } from './challenge-fixtures';
import { fitBoardToLevel } from './shared-board';

/** Deploy a level's board the way the game does, with the setup the board was fitted to */
function deployBoard(def: ChallengeDefinition, setup: ReturnType<typeof buildChallengeSetup>, board: Board) {
    const sim = new Simulation(seedFromString(def.id));
    sim.setTraffic(setup.traffic);
    sim.startRun(setup.outages);
    for (let i = 0; i < 60 * 120; i++) {
        sim.step(board, 1000 / 60);
        const run = sim.runState();
        if (run?.finished && run.summary) return scoreDeploy(def, board, run.summary);
    }
    throw new Error(`Deploy of ${def.id} did not finish`);
}

function intendedCode(id: string): string {
    const def = levelDefinition(id);
    const setup = buildChallengeSetup(def);
    return encodeBoard(applyFixture(def, setup.board, setup.serviceIds, LEVEL_FIXTURES[id]?.intended ?? []));
}

describe('fitting a shared board to a level', () => {
    it('scores every shared intended board exactly like the board it came from', () => {
        for (const def of CHALLENGE_DEFINITIONS) {
            const decoded = decodeBoard(intendedCode(def.id));
            if (!decoded) throw new Error(`${def.id}: code did not decode`);
            // A fresh session: new runtime ids for the pre-placed services
            const setup = buildChallengeSetup(def);
            const fit = fitBoardToLevel(def, setup.board.services, decoded.board);
            if (!fit.ok) throw new Error(`${def.id}: ${fit.problem}`);
            for (const id of setup.serviceIds) expect(fit.board.services.some((s) => s.id === id)).toBe(true);

            const expected = deployLevel(def, LEVEL_FIXTURES[def.id]?.intended ?? []);
            expect({ id: def.id, ...deployBoard(def, setup, fit.board) }).toEqual({ id: def.id, ...expected });
        }
    });

    it('refuses a board where a pre-placed service moved or is missing', () => {
        const def = levelDefinition('hot-reads');
        const setup = buildChallengeSetup(def);
        const moved = {
            ...setup.board,
            services: setup.board.services.map((s, i) => (i === 0 ? { ...s, gridY: s.gridY + 2 } : s)),
        };
        expect(fitBoardToLevel(def, setup.board.services, moved)).toEqual({ ok: false, problem: 'missingPreset' });
        const shared = decodeBoard(intendedCode('scale-out'));
        if (!shared) throw new Error('Test setup: code did not decode');
        expect(fitBoardToLevel(def, setup.board.services, shared.board)).toEqual({
            ok: false,
            problem: 'missingPreset',
        });
    });

    it('refuses services outside the palette or over the limit', () => {
        const def = levelDefinition('hot-reads');
        const setup = buildChallengeSetup(def);
        const extra = (type: ServiceType, gridX: number, gridY: number) => ({ id: `x${gridX}`, type, gridX, gridY });
        const withQueue = {
            ...setup.board,
            services: [...setup.board.services, extra(ServiceType.MESSAGE_QUEUE, 8, 0)],
        };
        expect(fitBoardToLevel(def, setup.board.services, withQueue)).toEqual({ ok: false, problem: 'notInPalette' });

        const limit = def.limits?.[ServiceType.CACHE] ?? 0;
        expect(limit).toBeGreaterThan(0);
        const caches = Array.from({ length: limit + 1 }, (_, i) => extra(ServiceType.CACHE, 2 + i * 3, 0));
        const tooMany = { ...setup.board, services: [...setup.board.services, ...caches] };
        expect(fitBoardToLevel(def, setup.board.services, tooMany)).toEqual({ ok: false, problem: 'overLimit' });
    });
});

describe('personal best', () => {
    it('ranks runs by stars, then cost, then P95', () => {
        const best = { stars: 2, cost: 200, p95: 150 };
        expect(isBetterRun({ stars: 3, cost: 300, p95: 300 }, best)).toBe(true);
        expect(isBetterRun({ stars: 1, cost: 50, p95: 50 }, best)).toBe(false);
        expect(isBetterRun({ stars: 2, cost: 190, p95: 400 }, best)).toBe(true);
        expect(isBetterRun({ stars: 2, cost: 200, p95: 140 }, best)).toBe(true);
        expect(isBetterRun({ stars: 2, cost: 200, p95: 150 }, best)).toBe(false);
    });

    it('never counts a run without stars, and takes any starred run when there is none', () => {
        expect(isBetterRun({ stars: 0, cost: 1, p95: 1 }, undefined)).toBe(false);
        expect(isBetterRun({ stars: 1, cost: 999, p95: 999 }, undefined)).toBe(true);
        expect(isBetterRun({ stars: 1, cost: 999, p95: 999 }, { stars: 0, cost: undefined, p95: undefined })).toBe(
            true,
        );
    });
});
