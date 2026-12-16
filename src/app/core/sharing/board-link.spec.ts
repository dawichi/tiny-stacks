import { buildChallengeSetup } from '../challenges/challenge-evaluation';
import { applyFixture, LEVEL_FIXTURES, levelDefinition } from '../challenges/challenge-fixtures';
import type { Board } from '../game/game-state.service';
import { ServiceType } from '../game/service-types.config';
import { MAX_BOARD_CODE_LENGTH } from '../storage/storage-schema';
import { decodeBoard, encodeBoard } from './board-link';

/** A board with every packed feature: settings, method and resource rules, weights, an Origin rate */
function richBoard(): Board {
    const def = levelDefinition('launch-day');
    const setup = buildChallengeSetup(def);
    const fixtures = LEVEL_FIXTURES['launch-day'];
    return applyFixture(def, setup.board, setup.serviceIds, fixtures?.intended ?? []);
}

/** The board without ids, so two boards with different ids compare equal when they match */
function shape(board: Board) {
    const index = new Map(board.services.map((s, i) => [s.id, i]));
    return {
        services: board.services.map(({ id: _id, ...rest }) => rest),
        connections: board.connections.map(({ id: _id, source, target, ...rest }) => ({
            ...rest,
            source: [index.get(source.serviceId), source.portIndex],
            target: [index.get(target.serviceId), target.portIndex],
        })),
    };
}

function pack(value: unknown): string {
    return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('board links', () => {
    it('round-trips every level board, with fresh ids', () => {
        for (const [id, fixtures] of Object.entries(LEVEL_FIXTURES)) {
            const def = levelDefinition(id);
            for (const ops of [[], fixtures.intended, fixtures.overbuilt]) {
                const setup = buildChallengeSetup(def);
                const board = applyFixture(def, setup.board, setup.serviceIds, ops);
                const decoded = decodeBoard(encodeBoard(board));
                expect(decoded && shape(decoded.board)).toEqual(shape(board));
                const ids = new Set(board.services.map((s) => s.id));
                expect(decoded?.board.services.some((s) => ids.has(s.id))).toBe(false);
            }
        }
    });

    it('keeps settings, route rules and Origin rates', () => {
        const board = richBoard();
        const origin = board.services.find((s) => s.type === ServiceType.ORIGIN);
        if (!origin) throw new Error('Test setup: no Origin');
        const decoded = decodeBoard(encodeBoard(board, { [origin.id]: 42 }));
        expect(decoded && shape(decoded.board)).toEqual(shape(board));
        expect(Object.values(decoded?.originRps ?? {})).toEqual([42]);
        expect(board.connections.some((c) => (c.filter?.resources ?? []).length > 0)).toBe(true);
    });

    it('is URL safe and short', () => {
        const code = encodeBoard(richBoard());
        expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(code.length).toBeLessThan(1000);
    });

    it('rejects codes that are not packed boards', () => {
        const valid = encodeBoard(richBoard());
        for (const code of [
            undefined,
            42,
            '',
            'not a code!',
            'bm90IGpzb24',
            pack([1, 2, 3]),
            pack({ v: 99, s: [], c: [] }),
            pack({ v: 1, s: 'x', c: [] }),
            'A'.repeat(MAX_BOARD_CODE_LENGTH + 1),
            `${valid}%`,
        ]) {
            expect(decodeBoard(code)).toBeNull();
        }
    });

    it('drops the parts that break the rules instead of failing', () => {
        const decoded = decodeBoard(
            pack({
                v: 1,
                s: [
                    ['origin', 0, 6],
                    ['rest_service', 4, 6],
                    ['rest_service', 4, 6], // overlaps the one before
                    ['mainframe', 8, 6], // unknown type
                    ['database', 99, 6], // off the grid
                    ['cache', 8, 2, { cacheSize: 'huge', rateLimit: 5 }], // bad and foreign settings
                ],
                c: [
                    [0, 0, 1, 0],
                    [1, 1, 7, 0], // no service 7
                    [1, 1, 'x', 0],
                    'junk',
                ],
                r: [
                    [0, 9999],
                    [1, 5], // not an Origin
                ],
            }),
        );
        expect(decoded?.board.services.map((s) => [s.type, s.gridX, s.gridY, s.settings])).toEqual([
            [ServiceType.ORIGIN, 0, 6, undefined],
            [ServiceType.REST_SERVICE, 4, 6, undefined],
            [ServiceType.CACHE, 8, 2, undefined],
        ]);
        expect(decoded?.board.connections).toHaveLength(1);
        expect(Object.values(decoded?.originRps ?? {})).toEqual([200]);
    });
});
