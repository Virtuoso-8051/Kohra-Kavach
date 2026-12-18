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

test('landing v2 (desktop)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('hero-scene')).toBeVisible();
  await page.waitForTimeout(6500); // preloader, headline reveal and a few seconds of the 3D loop
  await page.screenshot({ path: shot('v2-hero') });
  await page.mouse.wheel(0, 360);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: shot('v2-hero-scene') });
  await page.goto('/#story');
  await page.waitForTimeout(500);
  await page.getByTestId('how-step-3').click();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: shot('v2-story') });
  await page.goto('/#safe-speed');
  await page.getByTestId('visibility-slider').fill('50');
  await page.locator('#safe-speed').scrollIntoViewIfNeeded();
  await page.waitForTimeout(3000);
  await page.locator('#safe-speed').screenshot({ path: shot('v2-safe-speed') });
  await page.locator('#aws').scrollIntoViewIfNeeded();
  await page.getByTestId('node-iot').hover();
  await page.waitForTimeout(1800);
  await page.locator('#aws').screenshot({ path: shot('v2-aws') });
  await page.locator('#limits').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.locator('#limits').screenshot({ path: shot('v2-limits') });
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
