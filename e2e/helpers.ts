import { expect, type Page } from '@playwright/test';
import { CHALLENGE_DEFINITIONS } from '../src/app/core/challenges/challenge-definitions';

export const LEVEL_IDS = CHALLENGE_DEFINITIONS.map((d) => d.id);

/** Unlock every level before the app boots: one star on each, in the v2 progress format */
export async function unlockAllLevels(page: Page): Promise<void> {
    const levels = Object.fromEntries(LEVEL_IDS.map((id) => [id, { starsEarned: 1 }]));
    await page.addInitScript(
        (value) => {
            localStorage.setItem('tiny-stacks-challenge-progress', value);
        },
        JSON.stringify({ version: 2, levels }),
    );
}

/** Collect console errors and uncaught exceptions so a test can assert the page stayed clean */
export function trackErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));
    return errors;
}

export async function openLevel(page: Page, id: string): Promise<void> {
    await page.goto(`/challenges/${id}`);
    await page.getByRole('button', { name: 'Start building' }).click();
    await expect(page.getByRole('complementary')).toBeVisible();
}

interface Box {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/** Names of board services that sit under any of the given fixed panels */
export async function servicesUnder(page: Page, panelSelectors: string[]): Promise<string[]> {
    return page.evaluate((selectors) => {
        const rect = (el: Element): Box => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        };
        const panels = selectors.flatMap((s) => [...document.querySelectorAll(s)]).map(rect);
        const overlaps = (a: Box, b: Box) =>
            a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        return [...document.querySelectorAll('[aria-label*=". Column"]')]
            .filter((svc) => panels.some((p) => overlaps(rect(svc), p)))
            .map((svc) => svc.getAttribute('aria-label')?.split('.')[0] ?? '?');
    }, panelSelectors);
}
