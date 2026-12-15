import type { GameStateService, PlacedService } from '../game/game-state.service';
import type { ServiceType } from '../game/service-types.config';
import type { TickEngineService } from '../game/tick-engine.service';
import type { ChallengeDefinition } from './challenge.model';
import { applyFixture, LEVEL_FIXTURES } from './challenge-fixtures';

const TICK_MS = 1000 / 60;

export function runTicks(engine: TickEngineService, durationMs: number): void {
    const count = Math.ceil(durationMs / TICK_MS);
    for (let i = 0; i < count; i++) {
        engine.tickOnce(TICK_MS);
    }
}

export function mustFind<T>(items: T[], pred: (item: T) => boolean, label: string): T {
    const found = items.find(pred);
    if (!found) throw new Error(`Test setup: ${label} not found`);
    return found;
}

export function mustAt<T>(items: readonly T[], index: number, label: string): T {
    const item = items[index];
    if (item === undefined) throw new Error(`Test setup: ${label} missing at index ${index}`);
    return item;
}

export function mustPlace(gameState: GameStateService, type: ServiceType, x: number, y: number): PlacedService {
    const placed = gameState.addService(type, x, y);
    if (!placed) throw new Error(`Test setup: could not place ${type} at (${x},${y})`);
    return placed;
}

export function mustConnect(
    gameState: GameStateService,
    source: { serviceId: string; portIndex: number },
    target: { serviceId: string; portIndex: number },
): ReturnType<GameStateService['addConnection']> & {} {
    const conn = gameState.addConnection(source, target);
    if (!conn)
        throw new Error(
            `Test setup: could not connect ${source.serviceId}:${source.portIndex} → ${target.serviceId}:${target.portIndex}`,
        );
    return conn;
}

export type FixtureBoard = 'start' | 'intended' | 'overbuilt';

/**
 * Replace the active level's board with one of its reference boards. Starts from the board
 * `ChallengeService.loadChallenge` created, so service ids keep matching the level's traffic and
 * outages, and pre-placed services stay locked.
 */
export function loadFixtureBoard(gameState: GameStateService, def: ChallengeDefinition, fixture: FixtureBoard): void {
    const fixtures = LEVEL_FIXTURES[def.id];
    if (!fixtures) throw new Error(`Test setup: no fixtures for ${def.id}`);
    const board = { services: gameState.services(), connections: gameState.connections() };
    const serviceIds = [...gameState.lockedServiceIds()];
    if (serviceIds.length !== def.services.length) throw new Error(`Test setup: ${def.id} is not the loaded level`);
    const ops = fixture === 'start' ? [] : fixtures[fixture];
    gameState.loadBoard(applyFixture(def, board, serviceIds, ops), serviceIds);
}
