import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Review screenshots for the design check. Skipped unless KK_SHOT_DIR is set:
 *   KK_SHOT_DIR=E:/path/to/build npx playwright test screenshots
 */
const dir = process.env.KK_SHOT_DIR;
test.skip(!dir, 'set KK_SHOT_DIR to capture screenshots');
test.describe.configure({ mode: 'serial' });

const shot = (name: string) => join(dir ?? '.', `${name}.png`);
test.beforeAll(() => {
  if (dir) mkdirSync(dir, { recursive: true });
});

test('landing v3 (desktop)', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('hero-scene')).toBeVisible();
  await expect(page.getByTestId('film')).toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
  await page.waitForTimeout(6500); // preloader, headline reveal and a few seconds of the opening shot
  await page.screenshot({ path: shot('v3-landing-hero') });
  // One still per beat of the explainer film (the film is a pure function of its clock).
  await page.getByTestId('film-toggle').click();
  for (const [name, t] of [
    ['without', 14.8],
    ['detect', 23.5],
    ['fanout', 31],
    ['spoken', 34],
    ['operator', 44.5],
    ['result', 48.5],
  ] as const) {
    await page.evaluate(
      (x) => (window as unknown as { __kkFilm: { seek(t: number): void } }).__kkFilm.seek(x),
      t,
    );
    await page.waitForTimeout(1500);
    await page.getByTestId('film-stage').screenshot({ path: shot(`film-${name}`) });
  }
  await page.goto('/#safe-speed');
  await page.getByTestId('visibility-slider').fill('50');
  await page.locator('#safe-speed').scrollIntoViewIfNeeded();
  await page.waitForTimeout(3000);
  await page.locator('#safe-speed').screenshot({ path: shot('v3-landing-safe-speed') });
  await page.locator('#aws').scrollIntoViewIfNeeded();
  await page.getByTestId('node-iot').hover();
  await page.waitForTimeout(1800);
  await page.locator('#aws').screenshot({ path: shot('v3-landing-aws') });
  await page.locator('#limits').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.locator('#limits').screenshot({ path: shot('v3-landing-limits') });
});

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });

  test('drive WARNING (day) and night', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('kk.drive.paletteMode', 'day'));
    await page.goto('/drive?speed=3');
    await page.getByTestId('drive-start').click();
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-level', 'WARNING', {
      timeout: 40_000,
    });
    await page.waitForTimeout(600);
    await page.screenshot({ path: shot('drive-warning-phone') });
    await page.getByTestId('palette-toggle').click(); // day -> auto
    await page.getByTestId('palette-toggle').click(); // auto -> night
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot('drive-night-phone') });
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-level', 'CRITICAL', {
      timeout: 40_000,
    });
    await page.screenshot({ path: shot('drive-critical-night-phone') });
  });

  test('drive landscape (day)', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('kk.drive.paletteMode', 'day'));
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto('/drive?speed=3');
    await page.getByTestId('drive-start').click();
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-level', 'WARNING', {
      timeout: 40_000,
    });
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot('drive-warning-landscape') });
  });
});

test('diagnostics (desktop)', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1000 });
  await page.goto('/diag');
  await page.getByTestId('diag-vibrate').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: shot('diag') });
});
