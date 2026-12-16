import { type BrowserContext, expect, type Page } from '@playwright/test';
import { CHALLENGE_DEFINITIONS } from '../src/app/core/challenges/challenge-definitions';

export const LEVEL_IDS = CHALLENGE_DEFINITIONS.map((d) => d.id);

/**
 * Unlock every level before the app boots: one star on each, in the v2 progress format.
 * `withBest` also saves a personal best with wide numbers, so the sidebar shows its tallest form.
 */
export async function unlockAllLevels(page: Page, { withBest = false } = {}): Promise<void> {
    const best = { bestP95: 9999, bestErrorRate: 0, bestCost: 9999, bestBoard: 'eyJ2IjoxfQ' };
    const levels = Object.fromEntries(LEVEL_IDS.map((id) => [id, { starsEarned: 1, ...(withBest ? best : {}) }]));
    await page.addInitScript(
        (value) => {
            localStorage.setItem('tiny-stacks-challenge-progress', value);
        },
        JSON.stringify({ version: 2, levels }),
    );
}

/**
 * Remember every text the app copies, and still let the real clipboard write run. Only Chromium
 * lets a test read the clipboard back, so the specs read this record instead and run in any engine.
 */
export async function recordClipboard(target: BrowserContext | Page): Promise<void> {
    await target.addInitScript(() => {
        const clipboard = navigator.clipboard;
        if (!clipboard) return;
        const write = clipboard.writeText.bind(clipboard);
        clipboard.writeText = (text: string) => {
            (window as unknown as { lastCopied?: string }).lastCopied = text;
            return write(text).catch(() => undefined);
        };
    });
}

/** The text the app copied last (see `recordClipboard`) */
export async function lastCopied(page: Page): Promise<string> {
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { lastCopied?: string }).lastCopied))
        .toBeTruthy();
    return page.evaluate(() => (window as unknown as { lastCopied?: string }).lastCopied ?? '');
}

/** Clipboard permissions for the tests: only Chromium knows these names */
export const CLIPBOARD_PERMISSIONS = async (
    { browserName }: { browserName: string },
    use: (permissions: string[]) => Promise<void>,
): Promise<void> => use(browserName === 'chromium' ? ['clipboard-read', 'clipboard-write'] : []);

/** Collect console errors and uncaught exceptions so a test can assert the page stayed clean */
export function trackErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));
    return errors;
}

/**
 * Hot Reads' intended board, by pointer: drag a Cache from the palette, wire it between the REST
 * Service and the Database, remove the bypass, and set 4x speed. The harness scores it ★3 at $198.
 */
export async function buildHotReadsByHand(page: Page): Promise<void> {
    const board = page.getByRole('region', { name: 'Network design board' });
    await page.getByRole('button', { name: /Choose Cache for placement/ }).dragTo(board, {
        targetPosition: { x: 520, y: 360 },
    });
    await expect(page.getByRole('group', { name: /^Cache\. Column/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Choose Cache for placement, 0 remaining/ })).toBeDisabled();

    // Players connect by dragging from one port to another
    const wire = async (from: string, to: string) => {
        await page.getByRole('button', { name: from }).hover();
        await page.mouse.down();
        await page.getByRole('button', { name: to }).hover();
        await page.mouse.up();
    };
    await wire('REST Service output port 2', 'Cache input port 1');
    await wire('Cache output port 2', 'Database bidirectional port 1');
    await expect(page.getByRole('button', { name: 'Connection from REST Service to Cache' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Connection from Cache to Database' })).toBeVisible();

    // Click on the cable itself: the midpoint along the curve, not the middle of its bounding box
    const bypass = page.getByRole('button', { name: 'Connection from REST Service to Database' });
    const point = await bypass.evaluate((el) => {
        const path = el as unknown as SVGPathElement;
        const mid = path.getPointAtLength(path.getTotalLength() / 2);
        const screen = mid.matrixTransform(path.getScreenCTM() ?? undefined);
        return { x: screen.x, y: screen.y };
    });
    await page.mouse.click(point.x, point.y);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('button', { name: 'Connection from REST Service to Database' })).toHaveCount(0);

    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    await speed.click();
    await speed.click();
    await expect(speed).toHaveText('4×');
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
