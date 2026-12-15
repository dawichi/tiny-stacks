import { expect, type Page, test } from '@playwright/test';
import { servicesUnder, trackErrors } from './helpers';

/** Click a cable on its curve (its bounding box centre can be empty board) */
async function clickCable(page: Page, name: string): Promise<void> {
    const point = await page.getByRole('button', { name }).evaluate((el) => {
        const path = el as unknown as SVGPathElement;
        const mid = path.getPointAtLength(path.getTotalLength() / 2);
        const screen = mid.matrixTransform(path.getScreenCTM() ?? undefined);
        return { x: screen.x, y: screen.y };
    });
    await page.mouse.click(point.x, point.y);
}

async function wire(page: Page, from: string, to: string): Promise<void> {
    await page.getByRole('button', { name: from }).hover();
    await page.mouse.down();
    await page.getByRole('button', { name: to }).hover();
    await page.mouse.up();
}

/** The whole tutorial with a real pointer, through the scoring step to the celebration */
test('the tutorial teaches the board, then how deploys are scored', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/tutorial');
    const panel = page.getByRole('region', { name: 'Tutorial step' });
    /** Every step's panel stays clear of the header, the palette and the board's services */
    const layoutProblems: string[] = [];
    const checkLayout = async (step: number) => {
        await expect(panel).toContainText(`Step ${step} of 6`);
        const covered = await servicesUnder(page, ['[aria-label="Tutorial step"]', 'app-service-palette .palette']);
        if (covered.length > 0) layoutProblems.push(`step ${step} covers ${covered.join(', ')}`);
        const box = await panel.boundingBox();
        const header = await page.locator('header').boundingBox();
        const palette = await page.locator('app-service-palette .palette').boundingBox();
        if (!box || !header || !palette) throw new Error('missing layout boxes');
        if (box.y < header.y + header.height) layoutProblems.push(`step ${step} overlaps the header`);
        if (box.y + box.height > palette.y) layoutProblems.push(`step ${step} overlaps the palette`);
    };
    await checkLayout(1);
    await expect(page.getByRole('definition').first()).toBeVisible();

    await clickCable(page, 'Connection from Origin to Database');
    await page.keyboard.press('Delete');
    await checkLayout(2);

    const board = page.getByRole('region', { name: 'Network design board' });
    await page.getByRole('button', { name: /Choose Cache for placement/ }).dragTo(board, {
        targetPosition: { x: 504, y: 264 },
    });
    await checkLayout(3);

    await wire(page, 'REST Service output port 2', 'Cache input port 1');
    await checkLayout(4);
    await wire(page, 'Cache output port 2', 'Database bidirectional port 1');
    await checkLayout(5);

    await clickCable(page, 'Connection from REST Service to Cache');
    for (const method of ['POST', 'PUT', 'DELETE']) {
        await page.getByRole('button', { name: method, exact: true }).click();
    }
    await checkLayout(6);
    await expect(panel.getByRole('list', { name: 'Star rules' })).toContainText('Meets the SLO');
    expect(layoutProblems).toEqual([]);

    await panel.getByRole('button', { name: 'Got it' }).click();
    const done = page.getByRole('dialog', { name: 'Tutorial Complete!' });
    await expect(done).toBeVisible();
    await expect(done).toContainText('P95 target and a budget');
    expect(errors).toEqual([]);
});
