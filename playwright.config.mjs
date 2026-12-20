// End-to-end tests in a real browser against the real Worker + local database.
// Uses the Chrome already installed on the machine (channel: 'chrome'), so no browser download is needed.
// In CI (env CI set), Playwright's own Chromium is used after `npx playwright install chromium`.
import { defineConfig } from '@playwright/test';

const PORT = 8831;
const channel = process.env.CI ? undefined : process.env.PW_CHANNEL || 'chrome';

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node scripts/test-server.mjs --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    timeout: 120_000,
    reuseExistingServer: false,
    // Ask the test server to stop (SIGTERM) so it can shut down wrangler, which runs in its own
    // process group. Without this, Linux CI kills only the wrapper and the job hangs afterwards.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
});
