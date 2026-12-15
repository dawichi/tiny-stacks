import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ChallengeService } from '../../core/challenges/challenge.service';
import { mustPlace } from '../../core/challenges/challenge-test-helpers';
import { type Connection, GameStateService } from '../../core/game/game-state.service';
import { ServiceType } from '../../core/game/service-types.config';
import { RequestMethod } from '../../core/game/sim-types';
import { TickEngineService } from '../../core/game/tick-engine.service';
import { ServiceInspectorComponent } from './service-inspector.component';

function text(element: Element | null | undefined): string {
    return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

describe('Service inspector', () => {
    let fixture: ComponentFixture<ServiceInspectorComponent>;
    let root: HTMLElement;
    let gameState: GameStateService;
    let tickEngine: TickEngineService;

    beforeEach(() => {
        localStorage.clear();
        TestBed.configureTestingModule({ imports: [ServiceInspectorComponent] });
        gameState = TestBed.inject(GameStateService);
        tickEngine = TestBed.inject(TickEngineService);
        gameState.loadBoard({ services: [], connections: [] });
        fixture = TestBed.createComponent(ServiceInspectorComponent);
        root = fixture.nativeElement as HTMLElement;
        fixture.detectChanges();
    });

    afterEach(() => {
        TestBed.inject(ChallengeService).unloadChallenge();
        fixture.destroy();
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    function select(id: string): void {
        gameState.selectService(id);
        fixture.detectChanges();
    }

    function button(label: string): HTMLButtonElement {
        const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(label));
        if (!found) throw new Error(`Button "${label}" not found`);
        return found;
    }

    function settingsOf(id: string) {
        return gameState.services().find((s) => s.id === id)?.settings;
    }

    describe('Cache size', () => {
        it('starts small and switches size, cost and pressed state on click', () => {
            const cache = mustPlace(gameState, ServiceType.CACHE, 4, 4);
            select(cache.id);

            expect(button('Small').getAttribute('aria-pressed')).toBe('true');
            expect(text(root)).toContain('$1/s');

            button('Medium').click();
            fixture.detectChanges();
            expect(settingsOf(cache.id)?.cacheSize).toBe('medium');
            expect(button('Medium').getAttribute('aria-pressed')).toBe('true');
            expect(button('Small').getAttribute('aria-pressed')).toBe('false');
            expect(text(root.querySelector('.grid-cols-2'))).toContain('$2/s');

            button('Large').click();
            fixture.detectChanges();
            expect(settingsOf(cache.id)?.cacheSize).toBe('large');
        });

        it('is undoable', () => {
            const cache = mustPlace(gameState, ServiceType.CACHE, 4, 4);
            select(cache.id);
            button('Medium').click();
            gameState.undo();
            fixture.detectChanges();
            expect(settingsOf(cache.id)?.cacheSize).toBeUndefined();
        });

        it('cannot be changed while a deploy has the board locked', () => {
            const cache = mustPlace(gameState, ServiceType.CACHE, 4, 4);
            select(cache.id);
            gameState.editable.set(false);
            fixture.detectChanges();
            expect(button('Medium').disabled).toBe(true);
        });

        it('can be changed on a pre-placed, locked Cache', () => {
            const challenges = TestBed.inject(ChallengeService);
            challenges.loadChallenge('long-tail');
            const cache = gameState.services().find((s) => s.type === ServiceType.CACHE);
            if (!cache) throw new Error('Long Tail has no Cache');
            expect(gameState.isLocked(cache.id)).toBe(true);
            select(cache.id);
            button('Medium').click();
            expect(settingsOf(cache.id)?.cacheSize).toBe('medium');
            expect(text(root)).toContain('Pre-placed challenge service');
        });

        it('shows capacity next to the cached count while running', () => {
            const cache = mustPlace(gameState, ServiceType.CACHE, 4, 4);
            select(cache.id);
            button('Medium').click();
            tickEngine.running.set(true);
            tickEngine.tickOnce(16);
            fixture.detectChanges();
            expect(text(root)).toMatch(/\d+\/200 ?Cached/);
            tickEngine.running.set(false);
        });
    });

    describe('Gateway rate limit', () => {
        function checkbox(): HTMLInputElement {
            const input = root.querySelector<HTMLInputElement>('input[type="checkbox"]');
            if (!input) throw new Error('Rate limit checkbox not found');
            return input;
        }

        function slider(): HTMLInputElement | null {
            return root.querySelector<HTMLInputElement>('#gateway-rate-limit');
        }

        it('is off by default and turns on at 50 req/s', () => {
            const gateway = mustPlace(gameState, ServiceType.API_GATEWAY, 4, 4);
            select(gateway.id);
            expect(checkbox().checked).toBe(false);
            expect(slider()).toBeNull();
            expect(text(root)).toContain('Every request is let through');

            checkbox().click();
            fixture.detectChanges();
            expect(settingsOf(gateway.id)?.rateLimit).toBe(50);
            expect(slider()?.value).toBe('50');
            expect(text(root)).toContain('50 req/s');
        });

        it('clamps the slider into range and turns off cleanly', () => {
            const gateway = mustPlace(gameState, ServiceType.API_GATEWAY, 4, 4);
            select(gateway.id);
            checkbox().click();
            fixture.detectChanges();

            const input = slider();
            if (!input) throw new Error('slider missing');
            input.value = '120';
            input.dispatchEvent(new Event('change'));
            fixture.detectChanges();
            expect(settingsOf(gateway.id)?.rateLimit).toBe(120);

            checkbox().click();
            fixture.detectChanges();
            expect(settingsOf(gateway.id)).toEqual({});
            expect(slider()).toBeNull();
        });

        it('is only offered on Gateways', () => {
            const rest = mustPlace(gameState, ServiceType.REST_SERVICE, 4, 4);
            select(rest.id);
            expect(root.querySelector('input[type="checkbox"]')).toBeNull();
            expect(text(root)).not.toContain('Small');
            expect(text(root)).toContain('$2/s');
        });
    });

    describe('Connection path rules', () => {
        let connection: Connection;

        beforeEach(() => {
            const challenges = TestBed.inject(ChallengeService);
            const ids = challenges.getDefinitions().map((d) => d.id);
            for (const id of ids.slice(0, ids.indexOf('checkout'))) {
                challenges.progress.update((p) => ({ ...p, [id]: { starsEarned: 3 } }));
            }
            challenges.loadChallenge('checkout');
            const first = gameState.connections()[0];
            if (!first) throw new Error('Checkout has no connections');
            connection = first;
            gameState.selectedConnectionId.set(connection.id);
            fixture.detectChanges();
        });

        function current(): Connection {
            const found = gameState.connections().find((c) => c.id === connection.id);
            if (!found) throw new Error('connection vanished');
            return found;
        }

        function pathButton(resource: string): HTMLButtonElement {
            return button(`/${resource}`);
        }

        it('lists the resources the level traffic uses, all active by default', () => {
            const paths = [...root.querySelectorAll('button')].map(text).filter((t) => t.startsWith('/'));
            expect(paths).toContain('/orders');
            expect(paths).toContain('/payments');
            for (const p of paths) expect(pathButton(p.slice(1)).getAttribute('aria-pressed')).toBe('true');
        });

        it('turning one path off keeps the others, and turning it back on clears the rule', () => {
            pathButton('payments').click();
            fixture.detectChanges();
            const resources = current().filter?.resources ?? [];
            expect(resources).not.toContain('payments');
            expect(resources).toContain('orders');
            expect(pathButton('payments').getAttribute('aria-pressed')).toBe('false');

            pathButton('payments').click();
            fixture.detectChanges();
            expect(current().filter?.resources).toBeUndefined();
        });

        it('turning every path off falls back to allowing all', () => {
            const paths = [...root.querySelectorAll('button')].map(text).filter((t) => t.startsWith('/'));
            for (const p of paths) {
                pathButton(p.slice(1)).click();
                fixture.detectChanges();
            }
            expect(current().filter?.resources).toBeUndefined();
        });

        it('keeps the path rule when methods or weight change', () => {
            pathButton('payments').click();
            fixture.detectChanges();
            const resources = current().filter?.resources;

            button(RequestMethod.GET).click();
            fixture.detectChanges();
            expect(current().filter?.resources).toEqual(resources);
            expect(current().filter?.methods).not.toContain(RequestMethod.GET);

            const weight = root.querySelector<HTMLInputElement>('#connection-weight');
            if (!weight) throw new Error('weight slider missing');
            weight.value = '40';
            weight.dispatchEvent(new Event('input'));
            weight.dispatchEvent(new Event('change'));
            fixture.detectChanges();
            expect(current().filter?.weight).toBe(40);
            expect(current().filter?.resources).toEqual(resources);
        });

        it('keeps the method rule when the path rule changes', () => {
            button(RequestMethod.GET).click();
            fixture.detectChanges();
            const methods = current().filter?.methods;
            pathButton('orders').click();
            fixture.detectChanges();
            expect(current().filter?.methods).toEqual(methods);
        });
    });
});
