import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildChallengeSetup } from '../src/app/core/challenges/challenge-evaluation';
import { applyFixture } from '../src/app/core/challenges/challenge-fixtures';
import { type CustomLevel, customDefinition, decodeLevel } from '../src/app/core/challenges/custom-level';
import { ServiceType } from '../src/app/core/game/service-types.config';
import { encodeBoard } from '../src/app/core/sharing/board-link';
import { CLIPBOARD_PERMISSIONS, lastCopied, recordClipboard, servicesUnder, trackErrors } from './helpers';

test.use({ permissions: CLIPBOARD_PERMISSIONS });
test.beforeEach(({ context }) => recordClipboard(context));

/** Cache for reads and a Queue for orders: solves the editor's starting level */
function solutionCode(level: CustomLevel): string {
    const def = customDefinition(level);
    const setup = buildChallengeSetup(def);
    const board = applyFixture(def, setup.board, setup.serviceIds, [
        { disconnect: [1, 2] },
        { place: ServiceType.CACHE, as: 'cache', at: [13, 2] },
        { settings: 'cache', value: { cacheSize: 'medium' } },
        { connect: ['cache', 2] },
        { place: ServiceType.MESSAGE_QUEUE, as: 'mq', at: [13, 9] },
        { connect: ['mq', 2] },
        { connect: [1, 'cache'], resources: ['products', 'users'] },
        { connect: [1, 'mq'], resources: ['orders'] },
    ]);
    return encodeBoard(board);
}

async function deployAt4x(page: Page): Promise<void> {
    const speed = page.getByRole('button', { name: 'Change simulation speed' });
    while ((await speed.textContent())?.trim() !== '4×') await speed.click();
    await page.getByRole('button', { name: 'Deploy and score' }).click();
}

async function freshPlayer(browser: Browser, baseURL: string | undefined): Promise<Page> {
    const context = await browser.newContext({
        ...(baseURL ? { baseURL } : {}),
        viewport: { width: 1280, height: 800 },
    });
    return context.newPage();
}

test('a level goes from the editor through a test run to a link that plays the same for anyone', async ({
    page,
    browser,
    baseURL,
}) => {
    test.setTimeout(150_000);
    const errors = trackErrors(page);
    await page.goto('/challenges');
    await page.getByRole('link', { name: /Level editor/ }).click();
    await expect(page.getByRole('heading', { name: 'Level editor' })).toBeVisible();
    expect(await servicesUnder(page, ['aside', 'app-service-palette .palette'])).toEqual([]);

    // Name it, and offer only what the solution needs
    await page.getByRole('button', { name: '2. Traffic and rules' }).click();
    await page.getByLabel('Name').fill('Shop floor');
    const palette = page.getByRole('group', { name: 'Players can place' });
    for (const box of await palette.getByRole('checkbox').all()) await box.uncheck();
    const testButton = page.getByRole('button', { name: '3. Test your level' });
    await expect(testButton).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Before you can test' })).toContainText(
        'Offer players at least one service to place.',
    );
    await palette.getByLabel('Cache').check();
    await palette.getByLabel('Message Queue').check();
    await expect(testButton).toBeEnabled();
    await testButton.click();

    await expect(page).toHaveURL(/\/challenges\/custom\?level=/);
    const briefing = page.getByRole('dialog');
    await expect(briefing).toContainText('Custom level · Test run');
    await expect(briefing).toContainText('Shop floor');
    await expect(briefing).toContainText('How a test run works');

    // Solve it: open the creator's solution the way a shared board opens
    const levelCode = new URL(page.url()).searchParams.get('level') ?? '';
    const draft = decodeLevel(levelCode);
    expect(draft?.palette).toEqual([ServiceType.CACHE, ServiceType.MESSAGE_QUEUE]);
    if (!draft) return;
    await page.goto(`/challenges/custom?level=${levelCode}&board=${solutionCode(draft)}`);
    await page.getByRole('button', { name: 'Start building' }).click();
    await deployAt4x(page);
    const results = page.getByRole('dialog', { name: 'Test run results' });
    await expect(results).toBeVisible({ timeout: 40_000 });
    const ready = results.getByRole('region', { name: 'Your level is ready to share' });
    await expect(ready).toContainText('SLO: P95 under 800 ms. Budget: $335.');
    await expect(results).toContainText('$289 / $335');
    await ready.getByRole('button', { name: 'Copy level link' }).click();
    const link = await lastCopied(page);
    expect(link).toMatch(/\/challenges\/custom\?level=/);
    expect(errors).toEqual([]);

    // Another player opens the link: a finished level, scored exactly as for its creator
    const player = await freshPlayer(browser, baseURL);
    const playerErrors = trackErrors(player);
    await player.goto(link);
    const playerBriefing = player.getByRole('dialog');
    await expect(playerBriefing).toContainText('Custom level');
    await expect(playerBriefing).not.toContainText('Test run');
    await expect(playerBriefing).toContainText('P95 under 800 ms');
    await expect(playerBriefing).toContainText('$335 for the run');
    const shared = decodeLevel(new URL(link).searchParams.get('level'));
    if (!shared) throw new Error('the link does not decode');
    await player.goto(`${new URL(link).pathname}${new URL(link).search}&board=${solutionCode(shared)}`);
    await player.getByRole('button', { name: 'Start building' }).click();
    expect(await servicesUnder(player, ['aside', 'app-service-palette .palette'])).toEqual([]);
    await deployAt4x(player);
    await expect(player.getByRole('dialog', { name: 'Challenge complete!' })).toContainText('3 of 3 stars earned', {
        timeout: 40_000,
    });
    const progress = await player.evaluate(() => localStorage.getItem('tiny-stacks-challenge-progress'));
    expect(progress ?? '').not.toContain('custom');
    expect(playerErrors).toEqual([]);
    await player.context().close();
});

test('the draft survives a reload, and starting over resets it', async ({ page }) => {
    await page.goto('/editor');
    await page.getByRole('button', { name: '2. Traffic and rules' }).click();
    await page.getByLabel('Name').fill('Keep me');
    await page.reload();
    await page.getByRole('button', { name: '2. Traffic and rules' }).click();
    await expect(page.getByLabel('Name')).toHaveValue('Keep me');

    await page.getByRole('button', { name: 'Start over' }).click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('heading', { name: 'Starting board' })).toBeVisible();
    await page.getByRole('button', { name: '2. Traffic and rules' }).click();
    await expect(page.getByLabel('Name')).toHaveValue('My level');
});

test('leaving a test run goes back to the editor', async ({ page }) => {
    await page.goto('/editor');
    await page.getByRole('button', { name: '3. Test your level' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/editor$/);
    await expect(page.getByRole('heading', { name: 'Level editor' })).toBeVisible();
});

test('a broken level link goes to the challenge list', async ({ page }) => {
    await page.goto('/challenges/custom?level=not-a-level');
    await expect(page).toHaveURL(/\/challenges$/);
    await page.goto('/challenges/custom');
    await expect(page).toHaveURL(/\/challenges$/);
});
