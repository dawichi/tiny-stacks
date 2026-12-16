import { describe, expect, it } from 'vitest';
import { ServiceType } from '../game/service-types.config';
import { stringifyCode } from '../sharing/board-link';
import { deployLevel, type FixtureOp } from './challenge-fixtures';
import {
    type CustomLevel,
    calibrateLevel,
    customDefinition,
    decodeLevel,
    defaultCustomLevel,
    encodeLevel,
    levelProblems,
    MAX_PALETTE_SIZE,
    PLACEABLE_TYPES,
} from './custom-level';

/** Cache for reads, Queue for orders: solves the default level */
const SOLUTION: FixtureOp[] = [
    { disconnect: [1, 2] },
    { place: ServiceType.CACHE, as: 'cache', at: [13, 2] },
    { settings: 'cache', value: { cacheSize: 'medium' } },
    { connect: ['cache', 2] },
    { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [13, 9] },
    { connect: ['mq', 2] },
    { connect: [1, 'cache'], resources: ['products', 'users'] },
    { connect: [1, 'mq'], resources: ['orders'] },
];

function withService(level: CustomLevel, type: ServiceType, gridX: number, gridY: number): CustomLevel {
    const service = { id: `svc-${gridX}-${gridY}`, type, gridX, gridY };
    return { ...level, board: { ...level.board, services: [...level.board.services, service] } };
}

/** Pack an arbitrary object the way level codes are packed, for tampering tests */
function rawCode(level: CustomLevel, patch: Record<string, unknown>): string {
    const inner = JSON.parse(atob(encodeLevel(level).replace(/-/g, '+').replace(/_/g, '/')));
    return stringifyCode({ ...inner, ...patch });
}

describe('custom levels', () => {
    it('round-trips through a link without losing anything', () => {
        const level: CustomLevel = {
            ...defaultCustomLevel(),
            name: 'Black Friday',
            description: 'Everything at once.',
            traffic: { peak: 72, readPercent: 60, productKeys: 1000, paymentPercent: 25, botPercent: 15 },
            rules: { noLostWrites: true, gatewayEntry: true, autoscale: true },
            calibration: { slo: 800, budget: 420 },
        };
        level.outageServiceId = level.board.services[1]?.id ?? null;

        const decoded = decodeLevel(encodeLevel(level));
        expect(decoded).not.toBeNull();
        if (!decoded) return;
        expect(encodeLevel(decoded)).toBe(encodeLevel(level));
        expect(decoded.outageServiceId).toBe(decoded.board.services[1]?.id);
        expect(levelProblems(decoded)).toEqual([]);
    });

    it('lists what stops a level from being shared', () => {
        const level = defaultCustomLevel();
        expect(levelProblems(level)).toEqual([]);
        expect(levelProblems({ ...level, name: '  ' })).toEqual(['name']);
        expect(levelProblems({ ...level, palette: [] })).toEqual(['palette']);
        expect(levelProblems({ ...level, palette: [...PLACEABLE_TYPES] })).toEqual(
            PLACEABLE_TYPES.length > MAX_PALETTE_SIZE ? ['paletteSize'] : [],
        );
        expect(levelProblems(withService(level, ServiceType.CACHE, 2, 0))).toEqual(['clearance']);
        expect(levelProblems(withService(level, ServiceType.ORIGIN, 0, 10))).toEqual(['origin']);
        const noGateway = { ...level, palette: [ServiceType.CACHE], rules: { ...level.rules, gatewayEntry: true } };
        expect(levelProblems(noGateway)).toEqual(['gateway']);
        expect(levelProblems(withService(noGateway, ServiceType.API_GATEWAY, 4, 6))).toEqual([]);
        expect(levelProblems({ ...level, outageServiceId: 'gone' })).toEqual(['outage']);
    });

    it('treats links as untrusted: clamps numbers, drops unknowns, and rejects broken levels', () => {
        const level = defaultCustomLevel();
        expect(decodeLevel('not a level!')).toBeNull();
        expect(decodeLevel(stringifyCode({ v: 99 }))).toBeNull();
        expect(decodeLevel(rawCode(level, { n: '' }))).toBeNull();
        expect(decodeLevel(rawCode(level, { s: [] }))).toBeNull();

        const tampered = decodeLevel(
            rawCode(level, {
                n: 'Evil\u0000name<script>\nthat is far too long to fit in the header',
                t: [500, 33, 7, -10, 'x'],
                p: ['origin', 'cache', 'cache', 'mainframe'],
                q: ['w', 'zzz'],
                k: [123, 100],
                o: 99,
            }),
        );
        expect(tampered).not.toBeNull();
        if (!tampered) return;
        expect(tampered.name).toBe('Evil name<script> that is far too long t');
        expect(tampered.traffic).toEqual({
            peak: 100,
            readPercent: 35,
            productKeys: 200,
            paymentPercent: 0,
            botPercent: 0,
        });
        expect(tampered.palette).toEqual([ServiceType.CACHE]);
        expect(tampered.rules).toEqual({ noLostWrites: true, gatewayEntry: false, autoscale: false });
        expect(tampered.calibration).toBeUndefined();
        expect(tampered.outageServiceId).toBeNull();
    });

    it("keeps an unfinished draft, but never a draft's calibration", () => {
        const draft = { ...defaultCustomLevel(), name: '', calibration: { slo: 500 as const, budget: 100 } };
        const decoded = decodeLevel(encodeLevel(draft), { draft: true });
        expect(decoded?.name).toBe('');
        expect(decoded?.calibration).toBeUndefined();
    });

    it('becomes a level with its rules, its crash, and autoscaling only when offered', () => {
        const base = defaultCustomLevel();
        const rest = base.board.services[1];
        if (!rest) throw new Error('no REST Service');
        rest.settings = { autoscale: true };
        const level: CustomLevel = {
            ...base,
            description: 'A shop.',
            outageServiceId: rest.id,
            rules: { noLostWrites: true, gatewayEntry: true, autoscale: false },
            palette: [ServiceType.API_GATEWAY, ServiceType.CACHE],
        };

        const def = customDefinition(level);
        expect(def.requirements.map((r) => r.label)).toEqual([
            'All traffic enters via the Gateway',
            'No acknowledged write is lost',
        ]);
        expect(def.outages).toEqual([{ serviceIndex: 1, atMs: 12000, durationMs: 4000 }]);
        expect(def.services[1]?.settings).toBeUndefined();
        expect(def.uses).toEqual([]);
        expect(def.briefing).toContain('A shop.');
        expect(def.briefing).toContain('The REST Service at column 10, row 3 crashes');
        expect(def.briefing).toContain('This is a test run');

        const elastic = customDefinition({ ...level, rules: { ...level.rules, autoscale: true } });
        expect(elastic.services[1]?.settings).toEqual({ autoscale: true });
        expect(elastic.uses).toEqual(['autoscaling']);
    });

    it("calibrates from the creator's run, so their solution earns three stars and the start does not", () => {
        const level = defaultCustomLevel();
        const draft = customDefinition(level);
        const calibration = calibrateLevel(level, deployLevel(draft, SOLUTION));
        expect(calibration.ok).toBe(true);
        if (!calibration.ok) return;
        expect(calibration.slo).toBe(800);
        expect(calibration.budget).toBe(335);
        expect(calibration.startingStars).toBe(0);

        const published = customDefinition(calibration.level);
        expect(published.briefing).toContain('Its creator solved it');
        expect(deployLevel(published, SOLUTION).stars).toBe(3);
        const shared = decodeLevel(encodeLevel(calibration.level));
        expect(shared?.calibration).toEqual({ slo: 800, budget: 335 });
    });

    it('refuses to calibrate from a run that does not solve the level', () => {
        const level = defaultCustomLevel();
        expect(calibrateLevel(level, deployLevel(customDefinition(level)))).toEqual({ ok: false, problem: 'errors' });
        const lossy = { ...level, rules: { ...level.rules, noLostWrites: true } };
        const dropWrites: FixtureOp[] = [...SOLUTION.slice(0, 7)];
        const result = deployLevel(customDefinition(lossy), dropWrites);
        expect(calibrateLevel(lossy, result).ok).toBe(false);
    });
});
