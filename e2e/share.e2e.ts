import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildHotReadsByHand, CLIPBOARD_PERMISSIONS, lastCopied, recordClipboard, trackErrors } from './helpers';

test.use({ permissions: CLIPBOARD_PERMISSIONS });
test.beforeEach(({ context }) => recordClipboard(context));

async function readClipboard(page: Page): Promise<string> {
    return lastCopied(page);
}

/** A different player: a new browser context with its own (empty) localStorage */
async function freshPlayer(browser: Browser, baseURL: string | undefined): Promise<Page> {
    const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 800 },
    });
    await recordClipboard(context);
    return context.newPage();
}

async function deployAt4x(page: Page) {
    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    while ((await speed.textContent())?.trim() !== '4×') await speed.click();
    await page.getByRole('button', { name: 'Deploy and score' }).click();
    const results = page.getByRole('dialog', { name: /Challenge complete!|Deploy results/ });
    await expect(results).toBeVisible({ timeout: 30_000 });
    return results;
}

/**
 * Earn three stars by hand, share the board, and have another player open the link: they get the
 * same board on the same level, and it scores the same. The sharer's sidebar keeps the personal best.
 */
test('a shared level board opens for another player and scores the same', async ({ page, browser, baseURL }) => {
    test.setTimeout(150_000);
    const errors = trackErrors(page);
    await page.goto('/challenges/hot-reads');
    await page.getByRole('button', { name: 'Start building' }).click();
    await buildHotReadsByHand(page);

    const results = await deployAt4x(page);
    await expect(results).toContainText('$198 / $215');
    await results.getByRole('button', { name: 'Share this board' }).click();
    await expect(results.getByRole('button', { name: 'Link copied' })).toBeVisible();
    const link = await readClipboard(page);
    expect(link).toMatch(/\/challenges\/hot-reads\?board=[A-Za-z0-9_-]+$/);

    await results.getByRole('button', { name: 'Keep building' }).click();
    const best = page.getByRole('region', { name: 'Your best' });
    await expect(best).toContainText('$198');

    const friend = await freshPlayer(browser, baseURL);
    const friendErrors = trackErrors(friend);
    await friend.goto(link);
    const briefing = friend.getByRole('dialog');
    await expect(briefing).toContainText('This level opens with a shared board');
    await expect(friend).toHaveURL(/\/challenges\/hot-reads$/);
    await friend.getByRole('button', { name: 'Start building' }).click();
    await expect(friend.getByRole('group', { name: /^Cache\. Column/ })).toBeVisible();
    await expect(friend.getByRole('region', { name: 'Your best' })).toHaveCount(0);

    const friendResults = await deployAt4x(friend);
    await expect(friendResults).toContainText('3 of 3 stars earned');
    await expect(friendResults).toContainText('$198 / $215');
    await friend.context().close();
    expect([...errors, ...friendErrors]).toEqual([]);
});

test('the personal best loads back onto a fresh board and can be undone', async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto('/challenges/hot-reads');
    await page.getByRole('button', { name: 'Start building' }).click();
    await buildHotReadsByHand(page);
    const results = await deployAt4x(page);
    await results.getByRole('button', { name: 'Retry' }).click();
    await page.getByRole('button', { name: 'Start building' }).click();
    await expect(page.getByRole('group', { name: /^Cache\. Column/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Load best board' }).click();
    await expect(page.getByRole('group', { name: /^Cache\. Column/ })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Loaded your best board' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('group', { name: /^Cache\. Column/ })).toHaveCount(0);
});

test('a link to a board for another level is refused with a reason', async ({ page }) => {
    // Hot Reads has no Message Queue in its palette
    const foreign = btoa(
        JSON.stringify({
            v: 1,
            s: [
                ['origin', 0, 6],
                ['rest_service', 4, 5],
                ['database', 15, 5],
                ['message_queue', 9, 2],
            ],
            c: [[0, 0, 1, 0]],
        }),
    )
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    await page.goto(`/challenges/hot-reads?board=${foreign}`);
    await expect(page.getByRole('dialog')).toContainText('uses a service this level does not offer');
    await page.goto('/challenges/hot-reads?board=garbage!');
    await expect(page.getByRole('dialog')).toContainText('That board link is broken');
});

test('a shared sandbox opens without replacing the visitor’s own board', async ({ page, browser, baseURL }) => {
    const errors = trackErrors(page);
    await page.goto('/sandbox');
    const services = page.locator('[aria-label*=". Column"]');
    await expect(services).toHaveCount(5);
    await page.getByRole('button', { name: 'Copy share link' }).click();
    const link = await readClipboard(page);
    expect(link).toMatch(/\/sandbox\?board=[A-Za-z0-9_-]+$/);

    // The visitor's own sandbox is an empty board
    const visitor = await freshPlayer(browser, baseURL);
    await visitor.goto('/');
    await visitor.evaluate(() =>
        localStorage.setItem(
            'tiny-stacks-state',
            JSON.stringify({ version: 2, services: [], connections: [], originRps: {} }),
        ),
    );
    const own = visitor.locator('[aria-label*=". Column"]');

    await visitor.goto(link);
    const banner = visitor.getByRole('region', { name: 'Shared board' });
    await expect(banner).toBeVisible();
    await expect(own).toHaveCount(5);
    await expect(visitor).toHaveURL(/\/sandbox$/);

    // Leaving and coming back must not have saved the shared board over the visitor's own
    await visitor.reload();
    await expect(own).toHaveCount(0);

    await visitor.goto(link);
    await visitor.getByRole('button', { name: 'My board' }).click();
    await expect(banner).toHaveCount(0);
    await expect(own).toHaveCount(0);

    await visitor.goto(link);
    await visitor.getByRole('button', { name: 'Keep it' }).click();
    await expect(banner).toHaveCount(0);
    await visitor.reload();
    await expect(own).toHaveCount(5);

    await visitor.goto('/sandbox?board=garbage!');
    await expect(visitor.getByRole('status').filter({ hasText: 'That share link is broken' })).toBeVisible();
    await visitor.context().close();
    expect(errors).toEqual([]);
});
