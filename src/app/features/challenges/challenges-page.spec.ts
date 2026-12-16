import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CHALLENGE_DEFINITIONS, CHAPTERS } from '../../core/challenges/challenge-definitions';
import { dailyId, dailyLabel, todayLocal } from '../../core/challenges/daily';
import { CHALLENGE_PROGRESS_VERSION, StorageKeys } from '../../core/storage/storage.service';
import { ChallengesPageComponent } from './challenges-page.component';

function text(element: Element | null | undefined): string {
    return element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

/** Links to playable levels (the editor card is not a level) */
const LEVEL_LINKS = 'a.challenge-card[href^="/challenges/"]';

function render(): HTMLElement {
    TestBed.configureTestingModule({ imports: [ChallengesPageComponent], providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(ChallengesPageComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
}

describe('Challenge list', () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => {
        TestBed.resetTestingModule();
        localStorage.clear();
    });

    it('groups every level into its chapter, in order, after the daily deploy and the editor', () => {
        const root = render();
        const headings = [...root.querySelectorAll('h2')].map(text);
        expect(headings).toEqual([
            'Daily deploy',
            'Your own level',
            ...CHAPTERS.map((c) => `Chapter ${c.number} · ${c.name}`),
        ]);

        const names = [...root.querySelectorAll('.challenge-card .font-medium')].map(text);
        expect(names).toEqual([dailyLabel(todayLocal()), 'Level editor', ...CHALLENGE_DEFINITIONS.map((d) => d.name)]);
    });

    it('always offers the level editor', () => {
        const root = render();
        expect(root.querySelector('a.challenge-card[href="/editor"]')).not.toBeNull();
    });

    it('opens only the first level on a fresh start', () => {
        const root = render();
        const links = root.querySelectorAll(LEVEL_LINKS);
        expect(links).toHaveLength(1);
        expect(links[0]?.getAttribute('href')).toBe('/challenges/hot-reads');
        // Every level but the first, and the daily deploy
        expect(root.querySelectorAll('.challenge-card.locked')).toHaveLength(CHALLENGE_DEFINITIONS.length);
        expect(text(links[0])).toContain('SLO 800 ms · Budget $215');
    });

    it('shows earned stars, best cost, and unlocks the next level', () => {
        localStorage.setItem(
            StorageKeys.CHALLENGE_PROGRESS,
            JSON.stringify({
                version: CHALLENGE_PROGRESS_VERSION,
                levels: { 'hot-reads': { starsEarned: 2, bestCost: 197.6 } },
            }),
        );
        const root = render();
        const links = [...root.querySelectorAll(LEVEL_LINKS)];
        expect(links.map((a) => a.getAttribute('href'))).toEqual(['/challenges/hot-reads', '/challenges/long-tail']);
        expect(text(links[0])).toContain('2 of 3 stars earned');
        expect(text(links[0])).toContain('Best $198');
        expect(text(links[1])).not.toContain('Best');
    });

    it('opens the daily deploy with a star on Launch Day', () => {
        const today = dailyId(todayLocal());
        localStorage.setItem(
            StorageKeys.CHALLENGE_PROGRESS,
            JSON.stringify({
                version: CHALLENGE_PROGRESS_VERSION,
                levels: { 'launch-day': { starsEarned: 1 }, [today]: { starsEarned: 2 } },
            }),
        );
        const root = render();
        const daily = root.querySelector(`a.challenge-card[href="/challenges/${today}"]`);
        expect(daily).not.toBeNull();
        expect(text(daily)).toContain('2 of 3 stars earned');
    });

    it('ignores progress saved by the old eight-level version', () => {
        localStorage.setItem(
            StorageKeys.CHALLENGE_PROGRESS,
            JSON.stringify({ 'cache-layer': { starsEarned: 3 }, 'two-backends': { starsEarned: 3 } }),
        );
        const root = render();
        expect(root.querySelectorAll(LEVEL_LINKS)).toHaveLength(1);
    });
});
