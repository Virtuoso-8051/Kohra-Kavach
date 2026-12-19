import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Drive mode v3 idle screen: map-first, always live (no Demo/Live switch), glass overlays with one
 * big Start. The live drive itself (mock GPS, telemetry, alerts) is in live.spec.ts.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.describe('drive mode (map-first, idle)', () => {
  test('the map fills the screen, with one huge Start and no demo entry', async ({ page }) => {
    await page.goto('/drive?transport=loopback');
    const map = page.getByTestId('drive-map');
    await expect(map).toBeVisible();
    const box = await map.boundingBox();
    expect(box?.width).toBe(390);
    expect(box?.height).toBe(844);
    await expect(map).toHaveAttribute('data-ready', 'yes', { timeout: 15_000 });

    const start = page.getByTestId('drive-start');
    await expect(start).toBeVisible();
    await expect(start).toContainText('Start journey');
    expect((await start.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(72);

    await expect(page.getByTestId('source-toggle')).toHaveCount(0);
    await expect(page.getByTestId('source-demo')).toHaveCount(0);
    await expect(page.getByTestId('demo-badge')).toHaveCount(0);
    await expect(page.getByTestId('live-badge')).toBeVisible();

    // Speed lives in the bottom strip (no giant speedometer); no fog data before the drive.
    await expect(page.getByTestId('drive-strip')).toBeVisible();
    await expect(page.getByTestId('speed-value')).toHaveText('0');
    await expect(page.getByTestId('safe-speed-kmh')).toHaveText('–');
    const fontSize = await page
      .getByTestId('speed-value')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(44);
    expect(fontSize).toBeLessThan(96);
    if (process.env.KK_SHOT_DIR) {
      mkdirSync(process.env.KK_SHOT_DIR, { recursive: true });
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(process.env.KK_SHOT_DIR, 'v3-drive-phone-idle.png') });
    }
  });

  test('idle banner explains the one-tap journey, with a small test-mode link', async ({
    page,
  }) => {
    await page.goto('/drive?transport=loopback');
    const card = page.getByTestId('hazard-card');
    await expect(card).toHaveAttribute('data-state', 'idle');
    await expect(card).toContainText('One tap: Kohra Kavach finds your road');
    await expect(card).not.toContainText('Role');
    await expect(page.getByTestId('drive-test-mode')).toBeVisible();
    await expect(card).not.toContainText('Scripted demo');
  });

  test('Test mode opens the developer sheet with road and mode, and no role choice', async ({
    page,
  }) => {
    await page.goto('/drive?transport=loopback');
    await page.getByTestId('drive-test-mode').click();
    const sheet = page.getByTestId('live-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('dialog')).toHaveAccessibleName('Test mode');
    for (const id of ['mode-FIELD', 'mode-WALKING', 'mode-NORMAL', 'corridor-auto'])
      await expect(page.getByTestId(id)).toBeAttached();
    await expect(page.locator('[data-testid^="role-"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('location blocked: Start journey shows how to allow it, not the pre-flight sheet', async ({
    page,
    context,
  }) => {
    await context.clearPermissions();
    await page.goto('/drive?transport=loopback');
    await page.getByTestId('drive-start').click();
    const help = page.getByTestId('location-help');
    await expect(help).toBeVisible({ timeout: 25_000 });
    await expect(help.locator('[data-problem]')).toHaveAttribute('data-problem', /denied|off/);
    await expect(help).toContainText('Location');
    await expect(page.getByTestId('live-sheet')).toHaveCount(0);
    await expect(page.getByTestId('drive-stop')).toHaveCount(0);
    await expect(page.getByTestId('location-retry')).toBeVisible();
  });

  test('language toggle switches the driver text to Hindi', async ({ page }) => {
    await page.goto('/drive?transport=loopback');
    await page.getByTestId('lang-hi').click();
    await expect(page.getByTestId('drive-start')).toContainText('यात्रा शुरू करें');
    await page.getByTestId('lang-en').click();
    await expect(page.getByTestId('drive-start')).toContainText('Start journey');
  });

  test('the palette button switches to the night palette and back to day', async ({ page }) => {
    await page.goto('/drive?transport=loopback');
    const root = page.getByTestId('drive-root');
    await page.evaluate(() => localStorage.setItem('kk.drive.paletteMode', 'day'));
    await page.reload();
    await expect(root).toHaveAttribute('data-palette', 'day');
    await page.getByTestId('palette-toggle').click(); // day -> auto
    await page.getByTestId('palette-toggle').click(); // auto -> night
    await expect(root).toHaveAttribute('data-palette', 'night');
    const bg = await root.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toBe('rgb(5, 7, 10)');
  });

  test('has no horizontal scroll in portrait, landscape and desktop', async ({ page }) => {
    await page.goto('/drive?transport=loopback');
    for (const size of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(size);
      await expect(page.getByTestId('drive-start')).toBeInViewport();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
