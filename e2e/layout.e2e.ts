import { expect, test } from '@playwright/test';
import {
    defaultCustomLevel,
    encodeLevel,
    MAX_PALETTE_SIZE,
    PLACEABLE_TYPES,
} from '../src/app/core/challenges/custom-level';
import { LEVEL_IDS, openLevel, servicesUnder, unlockAllLevels } from './helpers';

/**
 * The objectives panel and the palette are fixed over the board's first columns. They must never
 * hide a pre-placed service (see docs/design/ui-layout.md, "Board clearance for challenge levels").
 */
test.describe('fixed panels leave the board readable', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    for (const id of LEVEL_IDS) {
        test(`${id}: no pre-placed service under the objectives panel or the palette`, async ({ page }) => {
            await unlockAllLevels(page, { withBest: true });
            await openLevel(page, id);
            await expect(page.getByRole('region', { name: 'Your best' })).toBeVisible();
            expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);
        });
    }

    test('sandbox example board: nothing under the live metrics or the palette', async ({ page }) => {
        await page.goto('/sandbox');
        await expect(page.getByRole('button', { name: 'Reset to example' })).toBeVisible();
        expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);
    });

    test('sandbox opened from a share link: the shared-board panel covers nothing', async ({ page }) => {
        await page.goto('/sandbox');
        // The example board is saved shortly after load; wait for it rather than racing the save
        await expect
            .poll(() =>
                page.evaluate(() => JSON.parse(localStorage.getItem('tiny-stacks-state') ?? '{}').services?.length),
            )
            .toBe(5);
        await page.getByRole('button', { name: 'Copy share link' }).click();
        const link = await page.evaluate(() => navigator.clipboard.readText());
        await page.goto(link);
        await expect(page.getByRole('region', { name: 'Shared board' })).toBeVisible();
        expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);
    });

    test('custom level at its tallest (full palette, both requirements): panels cover nothing', async ({ page }) => {
        const level = {
            ...defaultCustomLevel(),
            palette: PLACEABLE_TYPES.slice(0, MAX_PALETTE_SIZE),
            rules: { noLostWrites: true, gatewayEntry: true, autoscale: true },
            calibration: { slo: 1000 as const, budget: 9995 },
        };
        await page.goto(`/challenges/custom?level=${encodeLevel(level)}`);
        await page.getByRole('button', { name: 'Start building' }).click();
        await expect(page.getByRole('complementary')).toBeVisible();
        expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);
    });

    test('requirement and star rule rows stay on one line', async ({ page }) => {
        await unlockAllLevels(page);
        await openLevel(page, 'launch-day');
        const wrapped = await page.evaluate(() =>
            [...document.querySelectorAll('aside li')]
                .filter((li) => li.getBoundingClientRect().height > 20)
                .map((li) => li.textContent?.trim()),
        );
        expect(wrapped).toEqual([]);
    });
});
