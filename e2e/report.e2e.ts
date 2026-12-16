import { expect, test } from '@playwright/test';
import { openLevel, trackErrors, unlockAllLevels } from './helpers';

/**
 * Deploy Hot Reads as it starts (no Cache): the report must name the Database as the bottleneck,
 * draw the timeline, and show the hovered second.
 */
test('a failed deploy explains its bottleneck and draws the timeline', async ({ page }) => {
    test.setTimeout(90_000);
    const errors = trackErrors(page);
    await unlockAllLevels(page);
    await openLevel(page, 'hot-reads');
    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    await speed.click();
    await speed.click();
    await page.getByRole('button', { name: 'Deploy and score' }).click();

    const results = page.getByRole('dialog', { name: 'Deploy results' });
    await expect(results).toBeVisible({ timeout: 30_000 });
    const diagnosis = results.getByRole('list', { name: 'Diagnosis' });
    await expect(diagnosis).toContainText('Database ran out of room');
    await expect(diagnosis).toContainText('Cache');

    const chart = results.getByRole('img', { name: /Deploy timeline over \d+ seconds/ });
    await expect(chart).toBeVisible();
    // The dialog focuses its primary button (and may scroll) after opening: hover() measures the chart where it is now
    await expect(results.getByRole('button', { name: 'Keep building' })).toBeFocused();
    await chart.hover();
    await expect(results.getByText(/\d+ answered, \d+ failed/)).toBeVisible();

    // The report must fit the dialog without horizontal scrolling
    const overflow = await results.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(overflow).toBe(false);
    expect(errors).toEqual([]);
});
