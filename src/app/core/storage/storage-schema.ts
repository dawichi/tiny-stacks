import type { ChallengeProgress, ChallengeProgressEntry } from '../challenges/challenge.model';
import {
    type Board,
    type Connection,
    canConnectOnBoard,
    canPlaceOnBoard,
    GRID_CONFIG,
    isServiceType,
    type PlacedService,
} from '../game/game-state.service';
import {
    isCacheSize,
    RATE_LIMIT_MAX,
    RATE_LIMIT_MIN,
    type ServiceSettings,
    ServiceType,
} from '../game/service-types.config';
import { RequestMethod } from '../game/sim-types';
import { CHALLENGE_PROGRESS_VERSION, SANDBOX_STATE_VERSION, type SandboxState } from './storage.service';

/**
 * Validation for data read back from localStorage. Anything that doesn't match the current
 * rules (unknown service types, overlapping tiles, dangling connections, bad ports) is dropped
 * instead of crashing the app on load.
 */

const METHODS = Object.values(RequestMethod) as string[];

const RESOURCE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** Longest packed board accepted, from a link or storage. A full 20×14 grid packs well below this. */
export const MAX_BOARD_CODE_LENGTH = 8000;

/** Shape check for a packed board (see `board-link.ts`); decoding validates the content */
export function isBoardCode(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= MAX_BOARD_CODE_LENGTH &&
        /^[A-Za-z0-9_-]+$/.test(value)
    );
}

/** Longest packed custom level accepted: a packed board plus its name, description, traffic, and rules */
export const MAX_LEVEL_CODE_LENGTH = 9000;

/** Shape check for a packed custom level (see `custom-level.ts`); decoding validates the content */
export function isLevelCode(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= MAX_LEVEL_CODE_LENGTH &&
        /^[A-Za-z0-9_-]+$/.test(value)
    );
}

/** Untrusted text for display: control characters become spaces, runs of spaces collapse, length is capped */
export function sanitizeText(value: unknown, maxLength: number): string {
    if (typeof value !== 'string') return '';
    const printable = [...value].map((char) => ((char.codePointAt(0) ?? 0) < 32 || char === '\u007f' ? ' ' : char));
    return printable.join('').replace(/\s+/g, ' ').trim().slice(0, maxLength).trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Keep only settings that apply to this service type and hold valid values */
export function sanitizeSettings(type: ServiceType, raw: unknown): ServiceSettings | undefined {
    if (!isRecord(raw)) return undefined;
    const settings: ServiceSettings = {};
    if (type === ServiceType.CACHE && isCacheSize(raw['cacheSize'])) settings.cacheSize = raw['cacheSize'];
    const rate = raw['rateLimit'];
    if (type === ServiceType.API_GATEWAY && typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
        settings.rateLimit = Math.min(RATE_LIMIT_MAX, Math.max(RATE_LIMIT_MIN, Math.round(rate)));
    }
    if (type === ServiceType.REST_SERVICE && raw['autoscale'] === true) settings.autoscale = true;
    return Object.keys(settings).length > 0 ? settings : undefined;
}

/** Rebuild a board keeping only services and connections that are valid under the current rules */
export function sanitizeBoard(raw: { services?: unknown; connections?: unknown }): Board {
    const services: PlacedService[] = [];
    for (const item of Array.isArray(raw.services) ? raw.services : []) {
        if (!isRecord(item)) continue;
        const { id, type, gridX, gridY } = item;
        if (typeof id !== 'string' || id.trim().length === 0 || !isServiceType(type)) continue;
        if (typeof gridX !== 'number' || typeof gridY !== 'number') continue;
        if (services.some((s) => s.id === id)) continue;
        if (!canPlaceOnBoard(services, GRID_CONFIG, type, gridX, gridY)) continue;
        const settings = sanitizeSettings(type, item['settings']);
        services.push({ id, type, gridX, gridY, ...(settings ? { settings } : {}) });
    }

    const connections: Connection[] = [];
    for (const item of Array.isArray(raw.connections) ? raw.connections : []) {
        if (!isRecord(item) || typeof item['id'] !== 'string' || item['id'].trim().length === 0) continue;
        const source = item['source'];
        const target = item['target'];
        if (!isRecord(source) || !isRecord(target)) continue;
        if (
            typeof source['serviceId'] !== 'string' ||
            source['serviceId'].length === 0 ||
            typeof source['portIndex'] !== 'number' ||
            !Number.isInteger(source['portIndex'])
        )
            continue;
        if (
            typeof target['serviceId'] !== 'string' ||
            target['serviceId'].length === 0 ||
            typeof target['portIndex'] !== 'number' ||
            !Number.isInteger(target['portIndex'])
        )
            continue;
        const conn: Connection = {
            id: item['id'],
            source: { serviceId: source['serviceId'], portIndex: source['portIndex'] },
            target: { serviceId: target['serviceId'], portIndex: target['portIndex'] },
        };
        if (connections.some((c) => c.id === conn.id)) continue;
        if (!canConnectOnBoard(services, connections, conn.source, conn.target)) continue;

        const filter = item['filter'];
        if (isRecord(filter) && Array.isArray(filter['methods'])) {
            const methods = filter['methods'].filter((m): m is RequestMethod => METHODS.includes(m as string));
            const weight =
                typeof filter['weight'] === 'number' && Number.isFinite(filter['weight'])
                    ? Math.min(100, Math.max(1, filter['weight']))
                    : 100;
            const rawResources = Array.isArray(filter['resources']) ? filter['resources'] : [];
            const resources = rawResources.filter(
                (r): r is string => typeof r === 'string' && RESOURCE_PATTERN.test(r),
            );
            conn.filter = {
                methods: [...new Set(methods)],
                weight,
                ...(resources.length > 0 ? { resources: [...new Set(resources)] } : {}),
            };
        }
        connections.push(conn);
    }

    return { services, connections };
}

/**
 * Parse the persisted sandbox. Legacy saves (no version field) are migrated; unknown versions are discarded.
 */
export function sanitizeSandboxState(raw: unknown): SandboxState | null {
    if (!isRecord(raw)) return null;
    const version = raw['version'] ?? 0;
    // Versions 0 and 1 had no service settings or path rules; their boards load unchanged.
    if (version !== 0 && version !== 1 && version !== SANDBOX_STATE_VERSION) return null;

    const board = sanitizeBoard(raw);
    const originRps: Record<string, number> = {};
    const rawRps = raw['originRps'];
    if (isRecord(rawRps)) {
        for (const svc of board.services) {
            const rps = rawRps[svc.id];
            if (svc.type === ServiceType.ORIGIN && typeof rps === 'number' && Number.isFinite(rps)) {
                originRps[svc.id] = Math.min(200, Math.max(1, Math.round(rps)));
            }
        }
    }

    return { version: SANDBOX_STATE_VERSION, ...board, originRps };
}

/**
 * Parse persisted challenge progress, clamping star counts and dropping malformed entries.
 * Only the current version is kept: v1 stars measured a different scoring model (ADR 0001).
 */
export function sanitizeProgress(raw: unknown): ChallengeProgress {
    const progress: ChallengeProgress = {};
    if (!isRecord(raw) || raw['version'] !== CHALLENGE_PROGRESS_VERSION || !isRecord(raw['levels'])) return progress;

    for (const [id, value] of Object.entries(raw['levels'])) {
        if (
            id.trim().length === 0 ||
            !isRecord(value) ||
            typeof value['starsEarned'] !== 'number' ||
            !Number.isFinite(value['starsEarned'])
        )
            continue;
        const entry: ChallengeProgressEntry = {
            starsEarned: Math.min(3, Math.max(0, Math.floor(value['starsEarned']))),
        };
        for (const key of ['bestP95', 'bestErrorRate', 'bestCost'] as const) {
            const stat = value[key];
            if (typeof stat === 'number' && Number.isFinite(stat) && stat >= 0) entry[key] = stat;
        }
        if (isBoardCode(value['bestBoard'])) entry.bestBoard = value['bestBoard'];
        progress[id] = entry;
    }
    return progress;
}
