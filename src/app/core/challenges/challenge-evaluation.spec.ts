import { ServiceType } from '../game/service-types.config';
import { RequestMethod } from '../game/sim-types';
import { buildChallengeSetup, writesPartitioned } from './challenge-evaluation';
import { applyFixture, type FixtureOp, LEVEL_FIXTURES, levelDefinition } from './challenge-fixtures';

function writeWallBoard(ops: FixtureOp[]) {
    const def = levelDefinition('write-wall');
    const setup = buildChallengeSetup(def);
    return applyFixture(def, setup.board, setup.serviceIds, ops);
}

const DB2: FixtureOp = { place: ServiceType.DATABASE, as: 'db2', at: [15, 9] };
const RESOURCES = ['orders', 'payments', 'users'];

describe('each record lives in one Database', () => {
    it('holds with one Database, and with path rules giving each resource one home', () => {
        expect(writesPartitioned(writeWallBoard([]), RESOURCES)).toBe(true);
        expect(writesPartitioned(writeWallBoard(LEVEL_FIXTURES['write-wall']?.intended ?? []), RESOURCES)).toBe(true);
    });

    it('breaks when a resource can be written to either Database', () => {
        expect(writesPartitioned(writeWallBoard([DB2, { connect: [1, 'db2'] }]), RESOURCES)).toBe(false);
        // Rules by method only: orders are POSTs, so they could still go either way
        const byMethod = writeWallBoard([
            DB2,
            { rule: [1, 2], methods: [RequestMethod.POST] },
            { connect: [1, 'db2'], methods: [RequestMethod.POST, RequestMethod.PUT] },
        ]);
        expect(writesPartitioned(byMethod, RESOURCES)).toBe(false);
    });

    it('follows writes through a Cache on the way to a Database', () => {
        const throughCache = writeWallBoard([
            DB2,
            { place: ServiceType.CACHE, as: 'cache', at: [10, 1] },
            { rule: [1, 2], methods: [], resources: ['orders', 'products'] },
            { connect: [1, 'cache'], resources: ['payments', 'users'] },
            { connect: ['cache', 'db2'] },
            { connect: ['cache', 2], resources: ['payments'] },
        ]);
        expect(writesPartitioned(throughCache, ['users'])).toBe(true);
        expect(writesPartitioned(throughCache, ['payments'])).toBe(false);
    });
});
