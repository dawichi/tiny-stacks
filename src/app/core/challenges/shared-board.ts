import type { Board, PlacedService } from '../game/game-state.service';
import { autoscales } from '../game/service-types.config';
import type { ChallengeDefinition } from './challenge.model';
import { offersAutoscale } from './challenge-evaluation';

/** Why a board can't be loaded into a level, in words for the player */
export type FitProblem = 'missingPreset' | 'notInPalette' | 'overLimit' | 'setting';

export type FitResult = { ok: true; board: Board } | { ok: false; problem: FitProblem };

/**
 * Fit a decoded board onto a level whose pre-placed services already sit on the board with their
 * runtime ids. Each pre-placed service must appear in the shared board with the same type and
 * position: it takes over the existing id (so it stays locked) and keeps the shared settings.
 * Everything else must be a type from the level's palette, within its limits.
 */
export function fitBoardToLevel(def: ChallengeDefinition, presets: PlacedService[], shared: Board): FitResult {
    const idMap = new Map<string, string>();
    for (const preset of presets) {
        const match = shared.services.find(
            (s) => !idMap.has(s.id) && s.type === preset.type && s.gridX === preset.gridX && s.gridY === preset.gridY,
        );
        if (!match) return { ok: false, problem: 'missingPreset' };
        idMap.set(match.id, preset.id);
    }

    if (!offersAutoscale(def) && shared.services.some((s) => autoscales(s.type, s.settings))) {
        return { ok: false, problem: 'setting' };
    }

    const placed = new Map<string, number>();
    for (const svc of shared.services) {
        if (idMap.has(svc.id)) continue;
        if (!def.palette.includes(svc.type)) return { ok: false, problem: 'notInPalette' };
        const count = (placed.get(svc.type) ?? 0) + 1;
        placed.set(svc.type, count);
        const limit = def.limits?.[svc.type];
        if (limit !== undefined && count > limit) return { ok: false, problem: 'overLimit' };
    }

    const remap = (id: string) => idMap.get(id) ?? id;
    return {
        ok: true,
        board: {
            services: shared.services.map((svc) => ({ ...svc, id: remap(svc.id) })),
            connections: shared.connections.map((conn) => ({
                ...conn,
                source: { ...conn.source, serviceId: remap(conn.source.serviceId) },
                target: { ...conn.target, serviceId: remap(conn.target.serviceId) },
            })),
        },
    };
}

export const FIT_PROBLEM_MESSAGES: Record<FitProblem, string> = {
    missingPreset: "This board doesn't match the level: a pre-placed service is missing or was moved.",
    notInPalette: 'This board uses a service this level does not offer.',
    overLimit: 'This board uses more of a service than this level allows.',
    setting: 'This board turns on autoscaling, which this level does not offer.',
};
