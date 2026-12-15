import { defineConfig, devices } from '@playwright/test';

const PORT = 4310;

/**
 * Real-browser checks for what jsdom cannot see: layout (panels covering the board), pointer
 * drag and drop, and a full level played at real speed. Run with `bun run e2e`.
 */
export default defineConfig({
    testDir: './e2e',
    testMatch: '**/*.e2e.ts',
    fullyParallel: true,
    retries: 0,
    reporter: [['list']],
    use: {
        baseURL: `http://localhost:${PORT}`,
        viewport: { width: 1280, height: 800 },
        trace: 'retain-on-failure',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } }],
    webServer: {
        command: `bun run start -- --port ${PORT}`,
        url: `http://localhost:${PORT}`,
        reuseExistingServer: false,
        timeout: 120_000,
    },
});
