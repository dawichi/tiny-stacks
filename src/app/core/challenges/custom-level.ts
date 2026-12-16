import {
    type Board,
    createConnectionId,
    createServiceId,
    isServiceType,
    type PlacedService,
} from '../game/game-state.service';
import { getAllServiceTypes, getServiceConfig, ServiceType } from '../game/service-types.config';
import { isRecord, packServices, parseCode, stringifyCode, unpackServices } from '../sharing/board-link';
import { isLevelCode, sanitizeText } from '../storage/storage-schema';
import {
    type ChallengeDefinition,
    type DeployResult,
    type Requirement,
    SLO_VALUES,
    type SloMs,
} from './challenge.model';
import { metric, onlyInto, requireMetric, requireTopology, SLO_ERROR_RATE } from './challenge-conditions';
import { deployLevel } from './challenge-fixtures';
import {
    calibratedBudget,
    calibratedSlo,
    describeTraffic,
    PEAK_OUTAGE,
    PRODUCT_KEYS,
    type ProductKeys,
    profileTraffic,
    type TrafficProfile,
} from './traffic-profile';

/**
 * Custom levels, made in the level editor and shared by link.
 *
 * A creator draws the starting board, sets the traffic and rules, then solves the level. That run
 * sets the SLO and budget, the same way the daily deploy calibrates against its reference board, so
 * every shared level has been solved at least once. Links are untrusted: decoding validates every
 * field and rejects a level that breaks the editor's rules.
 */

/** Route id of the custom level being played (`/challenges/custom?level=…`) */
export const CUSTOM_LEVEL_ID = 'custom';
/** Name of the URL query parameter that carries a packed custom level */
export const LEVEL_QUERY_PARAM = 'level';
/** Current version of the packed format. Older versions are rejected. */
export const LEVEL_CODE_VERSION = 1;

export const NAME_MAX_LENGTH = 40;
export const DESCRIPTION_MAX_LENGTH = 200;
export const TRAFFIC_LIMITS = {
    peak: { min: 10, max: 100, step: 1 },
    readPercent: { min: 30, max: 95, step: 5 },
    paymentPercent: { min: 0, max: 50, step: 5 },
    botPercent: { min: 0, max: 40, step: 5 },
} as const;

/** Where every level puts its Origin, clear of the objectives panel and the palette */
export const ORIGIN_SPOT = { gridX: 0, gridY: 6 } as const;
/** The level panels cover the first columns, so other starting services sit at this column or right of it */
export const FIRST_FREE_COLUMN = 3;
/** Service types a level can offer players: everything but the Origin */
export const PLACEABLE_TYPES: readonly ServiceType[] = getAllServiceTypes().filter((t) => t !== ServiceType.ORIGIN);
/** The palette is two columns wide: a fourth row would reach down over the Origin */
export const MAX_PALETTE_SIZE = 6;

/** SLO and budget of a draft that has not been solved yet: loose enough not to get in the way */
const DRAFT_SLO: SloMs = 1500;
const DRAFT_BUDGET = 9999;

export interface CustomTraffic {
    peak: number;
    readPercent: number;
    productKeys: ProductKeys;
    /** Share of writes that are payments (confirmed synchronously) */
    paymentPercent: number;
    /** Share of all traffic that is scrapers */
    botPercent: number;
}

export interface CustomRules {
    noLostWrites: boolean;
    gatewayEntry: boolean;
    /** REST Services may autoscale */
    autoscale: boolean;
}

export interface CustomLevel {
    name: string;
    description: string;
    /** The starting board. Players get these services locked in place. */
    board: Board;
    traffic: CustomTraffic;
    /** A starting service that crashes during the peak */
    outageServiceId: string | null;
    palette: ServiceType[];
    rules: CustomRules;
    /** Set by the creator's solving run. Without it, the level is a draft. */
    calibration?: { slo: SloMs; budget: number };
}

// ── Defaults and rules ───────────────────────────────────────────────

/** A new level: an Origin, a REST Service, and a Database in a line, with moderate shop traffic */
export function defaultCustomLevel(): CustomLevel {
    const origin: PlacedService = { id: createServiceId(), type: ServiceType.ORIGIN, ...ORIGIN_SPOT };
    const rest: PlacedService = { id: createServiceId(), type: ServiceType.REST_SERVICE, gridX: 9, gridY: 2 };
    const db: PlacedService = { id: createServiceId(), type: ServiceType.DATABASE, gridX: 17, gridY: 5 };
    return {
        name: 'My level',
        description: '',
        board: {
            services: [origin, rest, db],
            connections: [
                {
                    id: createConnectionId(),
                    source: { serviceId: origin.id, portIndex: 0 },
                    target: { serviceId: rest.id, portIndex: 0 },
                },
                {
                    id: createConnectionId(),
                    source: { serviceId: rest.id, portIndex: 1 },
                    target: { serviceId: db.id, portIndex: 0 },
                },
            ],
        },
        traffic: { peak: 40, readPercent: 70, productKeys: 200, paymentPercent: 0, botPercent: 0 },
        outageServiceId: null,
        palette: inPaletteOrder([
            ServiceType.CACHE,
            ServiceType.REST_SERVICE,
            ServiceType.LOAD_BALANCER,
            ServiceType.MESSAGE_QUEUE,
            ServiceType.API_GATEWAY,
        ]),
        rules: { noLostWrites: true, gatewayEntry: false, autoscale: false },
    };
}

/** Palette types in the one order every level lists them, without repeats or the Origin */
export function inPaletteOrder(types: readonly unknown[]): ServiceType[] {
    return PLACEABLE_TYPES.filter((type) => types.some((t) => isServiceType(t) && t === type));
}

export type LevelProblem = 'name' | 'origin' | 'clearance' | 'palette' | 'paletteSize' | 'gateway' | 'outage';

export const LEVEL_PROBLEM_MESSAGES: Record<LevelProblem, string> = {
    name: 'Give the level a name.',
    origin: 'The level needs exactly one Origin, at column 1, row 7.',
    clearance: `Keep the other services in column ${FIRST_FREE_COLUMN + 1} or further right: the level panels cover the first columns.`,
    palette: 'Offer players at least one service to place.',
    paletteSize: `Offer at most ${MAX_PALETTE_SIZE} services: a longer palette covers the Origin.`,
    gateway: 'The Gateway entry rule needs an API Gateway on the board or in the palette.',
    outage: 'The crashing service is no longer on the board.',
};

/** What stops a level from being tested or shared. Empty when it is ready. */
export function levelProblems(level: CustomLevel): LevelProblem[] {
    const problems: LevelProblem[] = [];
    const { services } = level.board;
    if (level.name.trim().length === 0) problems.push('name');
    const origins = services.filter((s) => s.type === ServiceType.ORIGIN);
    const origin = origins[0];
    if (origins.length !== 1 || origin?.gridX !== ORIGIN_SPOT.gridX || origin.gridY !== ORIGIN_SPOT.gridY) {
        problems.push('origin');
    }
    if (services.some((s) => s.type !== ServiceType.ORIGIN && s.gridX < FIRST_FREE_COLUMN)) problems.push('clearance');
    if (level.palette.length === 0) problems.push('palette');
    if (level.palette.length > MAX_PALETTE_SIZE) problems.push('paletteSize');
    const hasGateway =
        level.palette.includes(ServiceType.API_GATEWAY) || services.some((s) => s.type === ServiceType.API_GATEWAY);
    if (level.rules.gatewayEntry && !hasGateway) problems.push('gateway');
    if (level.outageServiceId !== null && !outageTarget(level)) problems.push('outage');
    return problems;
}

/** Starting services that can crash during the run: anything but the Origin */
export function outageCandidates(board: Board): PlacedService[] {
    return board.services.filter((s) => s.type !== ServiceType.ORIGIN);
}

/** "REST Service at column 10, row 3": 1-based, as the board announces positions */
export function serviceLabel(service: PlacedService): string {
    return `${getServiceConfig(service.type).name} at column ${service.gridX + 1}, row ${service.gridY + 1}`;
}

function outageTarget(level: CustomLevel): PlacedService | undefined {
    return outageCandidates(level.board).find((s) => s.id === level.outageServiceId);
}

// ── Definition ───────────────────────────────────────────────────────

export function trafficProfile(t: CustomTraffic): TrafficProfile {
    return {
        peak: t.peak,
        readShare: t.readPercent / 100,
        productKeys: t.productKeys,
        paymentShare: t.paymentPercent / 100,
        botShare: t.botPercent / 100,
    };
}

/** The playable level. A draft gets a loose SLO and budget until its creator solves it. */
export function customDefinition(level: CustomLevel): ChallengeDefinition {
    const { services, connections } = level.board;
    const index = new Map(services.map((s, i) => [s.id, i]));
    const profile = trafficProfile(level.traffic);
    const outage = outageTarget(level);
    const outageIndex = outage ? index.get(outage.id) : undefined;

    const briefing = [
        level.description,
        ...describeTraffic(profile, 'Traffic'),
        outage ? `The ${serviceLabel(outage)} crashes for a few seconds during the peak.` : '',
        level.calibration
            ? 'Its creator solved it: the SLO and budget come from their run, with some slack.'
            : 'This is a test run. Solve your level, and your deploy sets its SLO and budget.',
    ];
    const requirements: Requirement[] = [];
    if (level.rules.gatewayEntry) {
        requirements.push(
            requireTopology(
                'All traffic enters via the Gateway',
                onlyInto(ServiceType.ORIGIN, ServiceType.API_GATEWAY),
            ),
        );
    }
    if (level.rules.noLostWrites) {
        requirements.push(requireMetric('No acknowledged write is lost', metric('lostWrites', '==', 0)));
    }

    return {
        id: CUSTOM_LEVEL_ID,
        name: level.name,
        chapter: 0,
        description: level.description || 'A level made in the level editor.',
        briefing: briefing.filter((part) => part.length > 0).join(' '),
        teaches: [],
        uses: level.rules.autoscale ? ['autoscaling'] : [],
        services: services.map((s) => {
            const settings = level.rules.autoscale ? s.settings : withoutAutoscale(s.settings);
            return { type: s.type, gridX: s.gridX, gridY: s.gridY, ...(settings ? { settings } : {}) };
        }),
        connections: connections.flatMap((c) => {
            const sourceIndex = index.get(c.source.serviceId);
            const targetIndex = index.get(c.target.serviceId);
            if (sourceIndex === undefined || targetIndex === undefined) return [];
            return [
                {
                    sourceIndex,
                    sourcePortIndex: c.source.portIndex,
                    targetIndex,
                    targetPortIndex: c.target.portIndex,
                    ...(c.filter ? { filter: c.filter } : {}),
                },
            ];
        }),
        traffic: [
            profileTraffic(
                profile,
                services.findIndex((s) => s.type === ServiceType.ORIGIN),
            ),
        ],
        ...(outageIndex !== undefined ? { outages: [{ serviceIndex: outageIndex, ...PEAK_OUTAGE }] } : {}),
        palette: [...level.palette],
        requirements,
        sloP95Ms: level.calibration?.slo ?? DRAFT_SLO,
        budget: level.calibration?.budget ?? DRAFT_BUDGET,
    };
}

function withoutAutoscale(settings: PlacedService['settings']): PlacedService['settings'] {
    if (!settings?.autoscale) return settings;
    const { autoscale: _, ...rest } = settings;
    return Object.keys(rest).length > 0 ? rest : undefined;
}

// ── Calibration ──────────────────────────────────────────────────────

export type CalibrationProblem = 'requirements' | 'errors' | 'slow';

export const CALIBRATION_PROBLEM_MESSAGES: Record<CalibrationProblem, string> = {
    requirements: 'Your solution has to meet every requirement before the level can be shared.',
    errors: `Your solution has to fail fewer than ${SLO_ERROR_RATE}% of requests before the level can be shared.`,
    slow: 'Your solution is too slow to set an SLO: its P95 has to stay under about 1275 ms.',
};

export type Calibration =
    | { ok: true; level: CustomLevel; slo: SloMs; budget: number; startingStars: number }
    | { ok: false; problem: CalibrationProblem };

/**
 * Turn the creator's solving run into the level's SLO and budget, with the daily deploy's slack, so
 * that solution earns three stars. Also scores the starting board, so the editor can warn when the
 * level is already solved as it stands.
 */
export function calibrateLevel(level: CustomLevel, result: DeployResult): Calibration {
    if (!result.requirementsPassed) return { ok: false, problem: 'requirements' };
    if (result.summary.errorRate >= SLO_ERROR_RATE) return { ok: false, problem: 'errors' };
    const slo = calibratedSlo(result.summary.p95Latency);
    if (slo === undefined) return { ok: false, problem: 'slow' };
    const budget = calibratedBudget(result.summary.cost);
    const calibrated: CustomLevel = { ...level, calibration: { slo, budget } };
    const startingStars = deployLevel(customDefinition(calibrated)).stars;
    return { ok: true, level: calibrated, slo, budget, startingStars };
}

// ── Codes ────────────────────────────────────────────────────────────

const RULE_KEYS = { noLostWrites: 'w', gatewayEntry: 'g', autoscale: 'a' } as const;

export function encodeLevel(level: CustomLevel): string {
    const outageIndex = level.board.services.findIndex((s) => s.id === level.outageServiceId);
    const t = level.traffic;
    return stringifyCode({
        v: LEVEL_CODE_VERSION,
        n: level.name,
        d: level.description,
        ...packServices(level.board),
        t: [t.peak, t.readPercent, t.productKeys, t.paymentPercent, t.botPercent],
        ...(outageIndex >= 0 ? { o: outageIndex } : {}),
        p: level.palette,
        q: (Object.keys(RULE_KEYS) as (keyof CustomRules)[]).filter((k) => level.rules[k]).map((k) => RULE_KEYS[k]),
        ...(level.calibration ? { k: [level.calibration.slo, level.calibration.budget] } : {}),
    });
}

/**
 * Rebuild a level from an untrusted code. Numbers are clamped to what the editor allows and unknown
 * values dropped. A level that breaks the editor's rules is rejected, unless `draft` is set (the
 * editor's own saved draft, which may be unfinished).
 */
export function decodeLevel(code: unknown, { draft = false } = {}): CustomLevel | null {
    if (!isLevelCode(code)) return null;
    const packed = parseCode(code);
    if (!isRecord(packed) || packed['v'] !== LEVEL_CODE_VERSION) return null;
    const unpacked = unpackServices(packed);
    if (!unpacked) return null;
    const { board, ids } = unpacked;

    const t = Array.isArray(packed['t']) ? packed['t'] : [];
    const keys = t[2];
    const outageIndex = packed['o'];
    const outageId =
        typeof outageIndex === 'number' && Number.isInteger(outageIndex) ? (ids[outageIndex] ?? null) : null;
    const rules = Array.isArray(packed['q']) ? packed['q'] : [];
    const palette = Array.isArray(packed['p']) ? packed['p'] : [];

    const level: CustomLevel = {
        name: sanitizeText(packed['n'], NAME_MAX_LENGTH),
        description: sanitizeText(packed['d'], DESCRIPTION_MAX_LENGTH),
        board,
        traffic: {
            peak: stepped(t[0], TRAFFIC_LIMITS.peak),
            readPercent: stepped(t[1], TRAFFIC_LIMITS.readPercent),
            productKeys: PRODUCT_KEYS.includes(keys as ProductKeys) ? (keys as ProductKeys) : 200,
            paymentPercent: stepped(t[3], TRAFFIC_LIMITS.paymentPercent),
            botPercent: stepped(t[4], TRAFFIC_LIMITS.botPercent),
        },
        outageServiceId: board.services.some((s) => s.id === outageId) ? outageId : null,
        palette: inPaletteOrder(palette),
        rules: {
            noLostWrites: rules.includes(RULE_KEYS.noLostWrites),
            gatewayEntry: rules.includes(RULE_KEYS.gatewayEntry),
            autoscale: rules.includes(RULE_KEYS.autoscale),
        },
    };
    const calibration = Array.isArray(packed['k']) ? packed['k'] : null;
    const [slo, budget] = calibration ?? [];
    if (
        !draft &&
        SLO_VALUES.includes(slo as SloMs) &&
        typeof budget === 'number' &&
        Number.isInteger(budget) &&
        budget > 0 &&
        budget <= DRAFT_BUDGET
    ) {
        level.calibration = { slo: slo as SloMs, budget };
    }
    if (!draft && levelProblems(level).length > 0) return null;
    return level;
}

/** A whole-number value inside the limits, snapped to the step; the minimum when it is not a number */
function stepped(value: unknown, limits: { min: number; max: number; step: number }): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return limits.min;
    const clamped = Math.min(limits.max, Math.max(limits.min, value));
    return limits.min + Math.round((clamped - limits.min) / limits.step) * limits.step;
}
