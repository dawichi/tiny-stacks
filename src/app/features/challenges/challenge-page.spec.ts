import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ChallengeService } from '../../core/challenges/challenge.service';
import { CHALLENGE_DEFINITIONS } from '../../core/challenges/challenge-definitions';
import { type FixtureBoard, loadFixtureBoard } from '../../core/challenges/challenge-test-helpers';
import { GameStateService } from '../../core/game/game-state.service';
import { TICK_MS, TickEngineService } from '../../core/game/tick-engine.service';
import { CHALLENGE_PROGRESS_VERSION, StorageKeys } from '../../core/storage/storage.service';
import { ChallengePageComponent } from './challenge-page.component';
import { ChallengesPageComponent } from './challenges-page.component';

function text(element: Element | null | undefined): string {
    return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

function buttonByText(root: HTMLElement, label: string): HTMLButtonElement {
    const button = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b).includes(label));
    if (!button) throw new Error(`Test setup: button "${label}" not found`);
    return button;
}

function storeStars(levels: Record<string, number>): void {
    const entries = Object.fromEntries(Object.entries(levels).map(([id, stars]) => [id, { starsEarned: stars }]));
    localStorage.setItem(
        StorageKeys.CHALLENGE_PROGRESS,
        JSON.stringify({ version: CHALLENGE_PROGRESS_VERSION, levels: entries }),
    );
}

describe('Challenge page', () => {
    let harness: RouterTestingHarness;
    let router: Router;
    let challenges: ChallengeService;
    let gameState: GameStateService;
    let tickEngine: TickEngineService;

    async function open(id: string): Promise<HTMLElement> {
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
        TestBed.configureTestingModule({
            providers: [
                provideRouter([
                    { path: 'challenges', component: ChallengesPageComponent },
                    { path: 'challenges/:id', component: ChallengePageComponent },
                ]),
            ],
        });
        router = TestBed.inject(Router);
        challenges = TestBed.inject(ChallengeService);
        gameState = TestBed.inject(GameStateService);
        tickEngine = TestBed.inject(TickEngineService);
        harness = await RouterTestingHarness.create(`/challenges/${id}`);
        return harness.routeNativeElement as HTMLElement;
    }

    /** Click a button, then stop the real-time timer: the test drives simulated time itself */
    function click(root: HTMLElement, label: string): void {
        buttonByText(root, label).click();
        tickEngine.pause();
        harness.detectChanges();
    }

    function useBoard(fixture: FixtureBoard): void {
        const def = challenges.activeChallenge();
        if (!def) throw new Error('Test setup: no active level');
        loadFixtureBoard(gameState, def, fixture);
        harness.detectChanges();
    }

    function runDeploy(root: HTMLElement, untilMs = Number.POSITIVE_INFINITY): void {
        click(root, 'Deploy and score');
        for (let t = 0; t < 120000 && t < untilMs && challenges.phase() === 'deploying'; t += TICK_MS) {
            tickEngine.tickOnce(TICK_MS);
        }
        harness.detectChanges();
    }

    function resultsDialog(root: HTMLElement): HTMLElement {
        const dialog = root.querySelector<HTMLElement>('[aria-labelledby="challenge-results-title"]');
        if (!dialog) throw new Error('Results dialog not shown');
        return dialog;
    }

    beforeEach(() => localStorage.clear());

    afterEach(() => {
        tickEngine?.stop();
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    it('briefs the level with its chapter, new concept, SLO, budget and star rules', async () => {
        const root = await open('hot-reads');
        const briefing = text(root.querySelector('[aria-labelledby="challenge-briefing-title"]'));

        expect(briefing).toContain('Hot Reads');
        expect(briefing).toContain('Find the bottleneck');
        expect(briefing).toMatch(/New: \w+/);
        expect(briefing).toContain('800 ms');
        expect(briefing).toContain('$215');
        for (const tier of ['It works', 'Meets the SLO', 'Within budget']) expect(briefing).toContain(tier);
    });

    it('plays Hot Reads end to end: build, deploy, three stars, then on to the next level', async () => {
        const root = await open('hot-reads');
        click(root, 'Start building');
        expect(root.querySelector('[aria-labelledby="challenge-briefing-title"]')).toBeNull();

        useBoard('intended');
        runDeploy(root);

        const results = resultsDialog(root);
        expect(text(results)).toContain('Challenge complete!');
        expect(text(results)).toContain('3 of 3 stars earned');
        expect(text(results)).toMatch(/Deploy cost \$\d+ \/ \$215|\$\d+ \/ \$215/);
        expect(text(results)).not.toContain('A requirement was not met');
        expect(results.querySelectorAll('article')).toHaveLength(3);

        const next = buttonByText(root, 'Next level');
        expect(next.disabled).toBe(false);
        next.click();
        await harness.fixture.whenStable();
        harness.detectChanges();

        expect(router.url).toBe('/challenges/long-tail');
        expect(challenges.activeChallenge()?.id).toBe('long-tail');
        expect(text(root.querySelector('[aria-labelledby="challenge-briefing-title"]'))).toContain('Long Tail');
    });

    it('keeps the next level locked after a zero-star deploy', async () => {
        const root = await open('hot-reads');
        click(root, 'Start building');
        runDeploy(root);

        expect(text(resultsDialog(root))).toContain('0 of 3 stars earned');
        expect(buttonByText(root, 'Next level').disabled).toBe(true);
    });

    it('returns to building with Keep building and lets the board be edited again', async () => {
        const root = await open('hot-reads');
        click(root, 'Start building');
        runDeploy(root);
        expect(gameState.editable()).toBe(false);

        click(root, 'Keep building');
        expect(root.querySelector('[aria-labelledby="challenge-results-title"]')).toBeNull();
        expect(gameState.editable()).toBe(true);
        expect(challenges.phase()).toBe('build');
    });

    it('redirects a locked level back to the list', async () => {
        await open('launch-day');
        await harness.fixture.whenStable();
        expect(router.url).toBe('/challenges');
    });

    it('opens a level once the previous one has a star', async () => {
        storeStars({ 'hot-reads': 1 });
        const root = await open('long-tail');
        expect(router.url).toBe('/challenges/long-tail');
        expect(text(root)).toContain('Long Tail');
    });

    it('shows live requirement status and explains a failed requirement in the results', async () => {
        const ids = CHALLENGE_DEFINITIONS.map((d) => d.id);
        storeStars(Object.fromEntries(ids.slice(0, ids.indexOf('scrapers')).map((id) => [id, 3])));
        const root = await open('scrapers');
        click(root, 'Start building');

        const sidebar = text(root.querySelector('aside') ?? root);
        expect(sidebar).toContain('All traffic enters via the Gateway');

        runDeploy(root);
        const results = text(resultsDialog(root));
        expect(results).toContain('A requirement was not met, so this run earns no stars.');
        expect(results).toMatch(/All traffic enters via the Gateway ?: not met/);
    });

    it('reports lost writes and write lag on a queue level', async () => {
        const ids = CHALLENGE_DEFINITIONS.map((d) => d.id);
        storeStars(Object.fromEntries(ids.slice(0, ids.indexOf('order-rush')).map((id) => [id, 3])));
        const root = await open('order-rush');
        click(root, 'Start building');
        useBoard('intended');
        runDeploy(root);

        const results = text(resultsDialog(root));
        expect(results).toContain('3 of 3 stars earned');
        expect(results).toContain('Write lag (P95)');
        expect(results).toContain('Lost writes');
    });

    it('marks crashed services as Down on the board during an outage', async () => {
        storeStars({ 'hot-reads': 3, 'long-tail': 3, 'scale-out': 3 });
        const root = await open('unreliable-hosts');
        click(root, 'Start building');
        useBoard('intended');
        tickEngine.running.set(true);

        runDeploy(root, 7000);
        tickEngine.running.set(true);
        harness.detectChanges();
        expect(challenges.phase()).toBe('deploying');
        const badges = [...root.querySelectorAll('span')].filter((s) => text(s) === 'Down');
        expect(badges.length).toBeGreaterThan(0);
    });
});
