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

/** Services and connections by index: the board part of every packed format */
export interface PackedServices {
    s: PackedService[];
    c: PackedConnection[];
}

interface PackedBoard extends PackedServices {
    v: number;
    /** Requests per second, by Origin index (sandbox only) */
    r?: [index: number, rps: number][];
}

export interface DecodedBoard {
    board: Board;
    /** Requests per second per Origin id, when the link carried any */
    originRps: Record<string, number>;
}

export function encodeBoard(board: Board, originRps: Record<string, number> = {}): string {
    const packed: PackedBoard = { v: BOARD_CODE_VERSION, ...packServices(board) };
    const rates = board.services.flatMap((svc, i): [number, number][] => {
        const rps = originRps[svc.id];
        return svc.type === ServiceType.ORIGIN && rps !== undefined ? [[i, rps]] : [];
    });
    if (rates.length > 0) packed.r = rates;
    return stringifyCode(packed);
}

/** Rebuild a board from a code, or null when the code is malformed. Invalid parts are dropped. */
export function decodeBoard(code: unknown): DecodedBoard | null {
    if (!isBoardCode(code)) return null;
    const packed = parseCode(code);
    if (!isRecord(packed) || packed['v'] !== BOARD_CODE_VERSION) return null;
    const unpacked = unpackServices(packed);
    if (!unpacked) return null;
    const { board, ids } = unpacked;

    const originRps: Record<string, number> = {};
    for (const entry of Array.isArray(packed['r']) ? packed['r'] : []) {
        if (!Array.isArray(entry)) continue;
        const id = idAt(ids, entry[0]);
        const rps = entry[1];
        const svc = board.services.find((s) => s.id === id);
        if (svc?.type === ServiceType.ORIGIN && typeof rps === 'number' && Number.isFinite(rps)) {
            originRps[svc.id] = Math.min(200, Math.max(1, Math.round(rps)));
        }
    }
    return { board, originRps };
}

/** Pack a board's services and connections by index, in board order */
export function packServices(board: Board): PackedServices {
    const index = new Map(board.services.map((svc, i) => [svc.id, i]));
    const packed: PackedServices = {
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
    return packed;
}

/**
 * Rebuild a board from untrusted packed services, with fresh ids, through the same validation as
 * localStorage. `ids[i]` is the id given to packed service `i`, which may have been dropped as invalid.
 */
export function unpackServices(packed: Record<string, unknown>): { board: Board; ids: string[] } | null {
    const rawServices = packed['s'];
    const rawConnections = packed['c'];
    if (!Array.isArray(rawServices) || !Array.isArray(rawConnections)) return null;
    const ids = rawServices.map(() => createServiceId());
    const services = rawServices.map((entry, i) =>
        Array.isArray(entry)
            ? { id: ids[i], type: entry[0], gridX: entry[1], gridY: entry[2], settings: entry[3] }
            : null,
    );
    const connections = rawConnections.map((entry) => {
        if (!Array.isArray(entry)) return null;
        return {
            id: createConnectionId(),
            source: { serviceId: idAt(ids, entry[0]), portIndex: entry[1] },
            target: { serviceId: idAt(ids, entry[2]), portIndex: entry[3] },
            filter: entry[4],
        };
    });
    return { board: sanitizeBoard({ services, connections }), ids };
}

/** Base64url JSON: the outer layer of every share code */
export function stringifyCode(value: unknown): string {
    return toBase64Url(JSON.stringify(value));
}

/** The JSON inside a base64url code, or undefined when it does not decode */
export function parseCode(code: string): unknown {
    try {
        return JSON.parse(fromBase64Url(code));
    } catch {
        return undefined;
    }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function idAt(ids: string[], value: unknown): string | undefined {
    return typeof value === 'number' && Number.isInteger(value) ? ids[value] : undefined;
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
