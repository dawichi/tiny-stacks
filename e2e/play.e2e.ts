import { expect, test } from '@playwright/test';
import { openLevel, trackErrors, unlockAllLevels } from './helpers';

/**
 * A player's first level, played with a real pointer at real speed (4x): drag a Cache from the
 * palette, wire it between the REST Service and the Database, remove the bypass, deploy.
 * The balance harness says this board earns three stars at $198; the browser must agree.
 */
test('Hot Reads: build the intended board by hand and earn three stars', async ({ page }) => {
    // A deploy is a 36 s scripted run plus drain; at 4x that is about 10 to 15 s of real time
    test.setTimeout(90_000);
    const errors = trackErrors(page);
    await page.goto('/challenges');
    await page.getByRole('link', { name: /Hot Reads/ }).click();
    await expect(page.getByRole('dialog')).toContainText('New: Cache');
    await page.getByRole('button', { name: 'Start building' }).click();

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

    await page.getByRole('button', { name: 'Deploy and score' }).click();
    const results = page.getByRole('dialog', { name: /Challenge complete!|Deploy results/ });
    await expect(results).toBeVisible({ timeout: 30_000 });
    await expect(results).toContainText('3 of 3 stars earned');
    await expect(results).toContainText('$198 / $215');

    await results.getByRole('button', { name: 'Next level' }).click();
    await expect(page).toHaveURL(/\/challenges\/long-tail$/);
    await expect(page.getByRole('dialog')).toContainText('Long Tail');
    expect(errors).toEqual([]);
});

test('a crashed backend shows a visible Down badge during the deploy', async ({ page }) => {
    await unlockAllLevels(page);
    await openLevel(page, 'unreliable-hosts');
    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    await speed.click();
    await speed.click();
    await page.getByRole('button', { name: 'Deploy and score' }).click();
    const badge = page.getByText('Down', { exact: true });
    await expect(badge.first()).toBeVisible({ timeout: 15_000 });
    // The badge must sit inside its service, not be clipped by the service's rounded box
    const clipped = await badge.first().evaluate((el) => {
        const box = el.getBoundingClientRect();
        const svc = el.closest('[role="group"]')?.getBoundingClientRect();
        return !svc || box.top < svc.top || box.left < svc.left || box.right > svc.right;
    });
    expect(clipped).toBe(false);
});

test('a locked level redirects to the list', async ({ page }) => {
    await page.goto('/challenges/launch-day');
    await expect(page).toHaveURL(/\/challenges$/);
    await expect(page.getByRole('heading', { name: 'Challenges' })).toBeVisible();
});
