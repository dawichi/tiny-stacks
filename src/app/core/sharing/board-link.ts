import { type Board, createConnectionId, createServiceId } from '../game/game-state.service';
import { ServiceType } from '../game/service-types.config';
import { isBoardCode, sanitizeBoard } from '../storage/storage-schema';

/**
 * Boards packed into a URL-safe string, for share links and saved personal bests.
 *
 * The code is base64url JSON with services by index instead of ids, so links stay short and never
 * carry ids from someone else's browser. Decoding treats the text as untrusted input: it rebuilds
 * the board with fresh ids and runs it through the same validation as localStorage.
 */

/** Current version of the packed format. Bump when the shape changes; older versions are rejected. */
export const BOARD_CODE_VERSION = 1;

/** Name of the URL query parameter that carries a shared board */
export const BOARD_QUERY_PARAM = 'board';

type PackedService = [type: string, gridX: number, gridY: number, settings?: unknown];
type PackedConnection = [source: number, sourcePort: number, target: number, targetPort: number, filter?: unknown];

interface PackedBoard {
    v: number;
    s: PackedService[];
    c: PackedConnection[];
    /** Requests per second, by Origin index (sandbox only) */
    r?: [index: number, rps: number][];
}

export interface DecodedBoard {
    board: Board;
    /** Requests per second per Origin id, when the link carried any */
    originRps: Record<string, number>;
}

export function encodeBoard(board: Board, originRps: Record<string, number> = {}): string {
    const index = new Map(board.services.map((svc, i) => [svc.id, i]));
    const packed: PackedBoard = {
        v: BOARD_CODE_VERSION,
        s: board.services.map((svc) => {
            const entry: PackedService = [svc.type, svc.gridX, svc.gridY];
            if (svc.settings && Object.keys(svc.settings).length > 0) entry.push(svc.settings);
            return entry;
        }),
        c: [],
    };
    for (const conn of board.connections) {
        const source = index.get(conn.source.serviceId);
        const target = index.get(conn.target.serviceId);
        if (source === undefined || target === undefined) continue;
        const entry: PackedConnection = [source, conn.source.portIndex, target, conn.target.portIndex];
        if (conn.filter) entry.push(conn.filter);
        packed.c.push(entry);
    }
    const rates = board.services.flatMap((svc, i): [number, number][] => {
        const rps = originRps[svc.id];
        return svc.type === ServiceType.ORIGIN && rps !== undefined ? [[i, rps]] : [];
    });
    if (rates.length > 0) packed.r = rates;
    return toBase64Url(JSON.stringify(packed));
}

/** Rebuild a board from a code, or null when the code is malformed. Invalid parts are dropped. */
export function decodeBoard(code: unknown): DecodedBoard | null {
    if (!isBoardCode(code)) return null;

    let packed: unknown;
    try {
        packed = JSON.parse(fromBase64Url(code));
    } catch {
        return null;
    }
    if (!isRecord(packed) || packed['v'] !== BOARD_CODE_VERSION) return null;
    if (!Array.isArray(packed['s']) || !Array.isArray(packed['c'])) return null;

    const ids = packed['s'].map(() => createServiceId());
    const services = packed['s'].map((entry, i) =>
        Array.isArray(entry)
            ? { id: ids[i], type: entry[0], gridX: entry[1], gridY: entry[2], settings: entry[3] }
            : null,
    );
    const idAt = (value: unknown): string | undefined =>
        typeof value === 'number' && Number.isInteger(value) ? ids[value] : undefined;
    const connections = packed['c'].map((entry) => {
        if (!Array.isArray(entry)) return null;
        return {
            id: createConnectionId(),
            source: { serviceId: idAt(entry[0]), portIndex: entry[1] },
            target: { serviceId: idAt(entry[2]), portIndex: entry[3] },
            filter: entry[4],
        };
    });
    const board = sanitizeBoard({ services, connections });

    const originRps: Record<string, number> = {};
    for (const entry of Array.isArray(packed['r']) ? packed['r'] : []) {
        if (!Array.isArray(entry)) continue;
        const id = idAt(entry[0]);
        const rps = entry[1];
        const svc = board.services.find((s) => s.id === id);
        if (svc?.type === ServiceType.ORIGIN && typeof rps === 'number' && Number.isFinite(rps)) {
            originRps[svc.id] = Math.min(200, Math.max(1, Math.round(rps)));
        }
    }
    return { board, originRps };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toBase64Url(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(code: string): string {
    const base64 = code.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
