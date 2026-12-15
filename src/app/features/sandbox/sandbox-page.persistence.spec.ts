import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { mustPlace } from '../../core/challenges/challenge-test-helpers';
import { GameStateService } from '../../core/game/game-state.service';
import { ServiceType } from '../../core/game/service-types.config';
import { RequestMethod } from '../../core/game/sim-types';
import { TickEngineService } from '../../core/game/tick-engine.service';
import { SANDBOX_STATE_VERSION, StorageKeys } from '../../core/storage/storage.service';
import { SandboxPageComponent } from './sandbox-page.component';

/** v2 settings (Cache size, rate limit, path rules) must survive leaving and reopening the Sandbox */
describe('Sandbox persistence of v2 settings', () => {
    function mount() {
        TestBed.configureTestingModule({ imports: [SandboxPageComponent], providers: [provideRouter([])] });
        const fixture = TestBed.createComponent(SandboxPageComponent);
        fixture.detectChanges();
        TestBed.inject(TickEngineService).pause();
        return { fixture, gameState: TestBed.inject(GameStateService) };
    }

    beforeEach(() => {
        localStorage.clear();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    });

    afterEach(() => {
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    it('saves and restores Cache size, Gateway rate limit and connection path rules', () => {
        const first = mount();
        const { gameState } = first;
        gameState.loadBoard({ services: [], connections: [] });
        const gateway = mustPlace(gameState, ServiceType.API_GATEWAY, 2, 2);
        const cache = mustPlace(gameState, ServiceType.CACHE, 8, 2);
        gameState.updateServiceSettings(gateway.id, { rateLimit: 80 });
        gameState.updateServiceSettings(cache.id, { cacheSize: 'large' });
        const conn = gameState.addConnection(
            { serviceId: gateway.id, portIndex: 1 },
            { serviceId: cache.id, portIndex: 0 },
        );
        if (!conn) throw new Error('Test setup: could not connect Gateway to Cache');
        gameState.updateConnectionFilter(conn.id, {
            methods: [RequestMethod.GET],
            weight: 60,
            resources: ['products'],
        });
        first.fixture.detectChanges();
        first.fixture.destroy();

        const saved = JSON.parse(localStorage.getItem(StorageKeys.GAME_STATE) ?? '{}');
        expect(saved.version).toBe(SANDBOX_STATE_VERSION);

        TestBed.resetTestingModule();
        const second = mount();
        const services = second.gameState.services();
        expect(services.find((s) => s.id === gateway.id)?.settings).toEqual({ rateLimit: 80 });
        expect(services.find((s) => s.id === cache.id)?.settings).toEqual({ cacheSize: 'large' });
        expect(second.gameState.connections()[0]?.filter).toEqual({
            methods: [RequestMethod.GET],
            weight: 60,
            resources: ['products'],
        });
        second.fixture.destroy();
    });

    it('drops tampered settings instead of loading them', () => {
        localStorage.setItem(
            StorageKeys.GAME_STATE,
            JSON.stringify({
                version: SANDBOX_STATE_VERSION,
                services: [
                    { id: 'c', type: ServiceType.CACHE, gridX: 2, gridY: 2, settings: { cacheSize: 'huge' } },
                    { id: 'g', type: ServiceType.API_GATEWAY, gridX: 6, gridY: 2, settings: { rateLimit: 99999 } },
                ],
                connections: [],
                originRps: {},
            }),
        );
        const { fixture, gameState } = mount();
        const cache = gameState.services().find((s) => s.id === 'c');
        const gateway = gameState.services().find((s) => s.id === 'g');
        expect(cache?.settings?.cacheSize).toBeUndefined();
        expect(gateway?.settings?.rateLimit ?? 0).toBeLessThanOrEqual(200);
        fixture.destroy();
    });
});
