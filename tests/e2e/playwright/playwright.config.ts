import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const PORT = Number(process.env.E2E_PORT ?? 4173);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const skipBuild = process.env.E2E_SKIP_BUILD === '1';

/**
 * End-to-end tests for the web app. The same flows are reused to record the demo video:
 * set E2E_VIDEO=1 to record every test at 1080p. Run against a deployed URL with E2E_BASE_URL.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    // The service worker would cache builds between runs.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    video:
      process.env.E2E_VIDEO === '1' ? { mode: 'on', size: { width: 1920, height: 1080 } } : 'off',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `${skipBuild ? '' : 'npm run build -w @kk/web && '}npm run preview -w @kk/web -- --host 127.0.0.1 --port ${PORT} --strictPort`,
        cwd: root,
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: 'ignore',
        stderr: 'pipe',
      },
});
