import { expect, test } from '@playwright/test';
import { servicesUnder, trackErrors, unlockAllLevels } from './helpers';

test('the daily deploy is locked until Launch Day has a star', async ({ page }) => {
    await page.goto('/challenges');
    const daily = page.getByRole('region', { name: 'Daily deploy' });
    await expect(daily).toContainText('Earn a star on Launch Day to unlock it');
    await expect(daily.getByRole('link')).toHaveCount(0);
});

test("today's daily deploy opens from the list, explains itself, and leaves the board readable", async ({ page }) => {
    const errors = trackErrors(page);
    await unlockAllLevels(page);
    await page.goto('/challenges');
    await page.getByRole('region', { name: 'Daily deploy' }).getByRole('link').click();
    await expect(page).toHaveURL(/\/challenges\/daily-\d{4}-\d{2}-\d{2}$/);

    const briefing = page.getByRole('dialog');
    await expect(briefing).toContainText(/Daily deploy · \w+day, \w+ \d+/);
    await expect(briefing).toContainText(/Today's traffic peaks at \d+ requests per second/);
    await page.getByRole('button', { name: 'Start building' }).click();
    await expect(page.getByRole('complementary')).toContainText('Daily deploy');
    expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);
    expect(errors).toEqual([]);
});

test('a future daily is not playable', async ({ page }) => {
    await unlockAllLevels(page);
    await page.goto('/challenges/daily-2999-01-01');
    await expect(page).toHaveURL(/\/challenges$/);
});
