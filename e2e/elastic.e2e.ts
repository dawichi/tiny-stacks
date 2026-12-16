import { expect, test } from '@playwright/test';
import { openLevel, trackErrors, unlockAllLevels } from './helpers';

/**
 * Lunch Rush, played in the browser: turn on autoscaling in the inspector, deploy, watch the REST
 * Service grow instances during the rush, and earn three stars at the harness price.
 */
test('Lunch Rush: autoscaling grows the REST Service through the rush and earns three stars', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = trackErrors(page);
    await unlockAllLevels(page);
    await openLevel(page, 'lunch-rush');

    await page.getByRole('group', { name: /^REST Service\. Column/ }).click();
    const autoscale = page.getByRole('checkbox', { name: 'Autoscale' });
    await expect(autoscale).not.toBeChecked();
    await autoscale.check();
    await expect(page.getByText(/1 to 4 instances, aiming for 70% busy/)).toBeVisible();

    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    while ((await speed.textContent())?.trim() !== '4×') await speed.click();
    await page.getByRole('button', { name: 'Deploy and score' }).click();

    // The rush starts 26 s into the run: about 7 s of real time at 4x
    await expect(page.getByTitle(/^[2-4] running/)).toBeVisible({ timeout: 30_000 });

    const results = page.getByRole('dialog', { name: /Challenge complete!|Deploy results/ });
    await expect(results).toBeVisible({ timeout: 40_000 });
    await expect(results).toContainText('3 of 3 stars earned');
    await expect(results).toContainText('$308 / $335');
    expect(errors).toEqual([]);
});

test('autoscaling is not offered before the level that teaches it', async ({ page }) => {
    await unlockAllLevels(page);
    await openLevel(page, 'scale-out');
    await page.getByRole('group', { name: /^REST Service\. Column/ }).click();
    await expect(page.getByText('Business logic.')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Autoscale' })).toHaveCount(0);
});
