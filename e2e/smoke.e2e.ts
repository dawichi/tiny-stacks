import { expect, test } from '@playwright/test';
import { LEVEL_IDS, trackErrors, unlockAllLevels } from './helpers';

/** Every route renders in a real browser without console errors */
test.describe('routes render cleanly', () => {
    const routes: [string, string | RegExp][] = [
        ['/', 'Challenges'],
        ['/tutorial', 'Step 1 of'],
        ['/sandbox', 'Live system'],
        ['/challenges', 'Chapter 1'],
    ];

    for (const [path, text] of routes) {
        test(path, async ({ page }) => {
            const errors = trackErrors(page);
            await page.goto(path);
            await expect(page.locator('body')).toContainText(text);
            await page.waitForTimeout(1000);
            expect(errors).toEqual([]);
        });
    }

    test('every level opens its briefing and starts building', async ({ page }) => {
        const errors = trackErrors(page);
        await unlockAllLevels(page);
        for (const id of LEVEL_IDS) {
            await page.goto(`/challenges/${id}`);
            await expect(page.getByRole('dialog')).toContainText(/Chapter \d/);
            await page.getByRole('button', { name: 'Start building' }).click();
            await expect(page.getByRole('button', { name: 'Deploy and score' })).toBeVisible();
        }
        expect(errors).toEqual([]);
    });
});
