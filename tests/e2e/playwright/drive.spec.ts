import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

/** Records every distinct hazard level shown, in order, from the first moment of the page. */
async function recordLevels(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __levels: string[] }).__levels = seen;
    const sample = () => {
      const level = document
        .querySelector('[data-testid="hazard-card"]')
        ?.getAttribute('data-level');
      const state = document
        .querySelector('[data-testid="hazard-card"]')
        ?.getAttribute('data-state');
      if (state === 'running' && level && seen[seen.length - 1] !== level) seen.push(level);
    };
    new MutationObserver(sample).observe(document, {
      subtree: true,
      attributes: true,
      childList: true,
      attributeFilter: ['data-level', 'data-state'],
    });
  });
}

test.describe('drive mode (demo feed)', () => {
  test('idle screen is glanceable with one huge Start button', async ({ page }) => {
    await page.goto('/drive');
    await expect(page.getByTestId('drive-start')).toBeVisible();
    const box = await page.getByTestId('drive-start').boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(72);
    await expect(page.getByTestId('demo-badge')).toBeVisible();
    await expect(page.getByTestId('speed-value')).toHaveText('0');
    // Safe speed is shown before anything starts (60 m of demo fog).
    await expect(page.getByTestId('safe-speed-kmh')).toHaveText('60');
    const fontSize = await page
      .getByTestId('speed-value')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(96);
  });

  test('idle copy follows the chosen mode, with no stale "next build" text', async ({ page }) => {
    await page.goto('/drive');
    const card = page.getByTestId('hazard-card');
    await expect(card).toContainText('Scripted demo on the Yamuna Expressway (no real sensors).');
    await expect(card).not.toContainText('next build');
    await page.getByTestId('source-live').click();
    await expect(card).toContainText(
      'Live mode: real GPS and motion. Tap Check phone and start. Recording starts automatically.',
    );
    await expect(page.getByTestId('idle-live-meta')).toContainText('Role:');
    await expect(card).not.toContainText('next build');
    await expect(card).not.toContainText('scripted demo drive');
  });

  test('the demo drive goes through every alert level and finishes', async ({ page }) => {
    await recordLevels(page);
    await page.goto('/drive?speed=10');
    await page.getByTestId('drive-start').click();
    await expect(page.getByTestId('drive-stop')).toBeVisible();
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-state', 'finished', {
      timeout: 45_000,
    });
    const levels = await page.evaluate(
      () => (window as unknown as { __levels: string[] }).__levels,
    );
    const order = ['ADVISORY', 'WARNING', 'CRITICAL'].map((l) => levels.indexOf(l));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    await expect(page.getByTestId('hazard-card')).toContainText('Demo complete');
    await expect(page.getByTestId('drive-start')).toContainText('Run the demo again');
  });

  test('WARNING shows the distance, the queue speed and "Why this alert?"', async ({ page }) => {
    await page.goto('/drive?speed=3');
    await page.getByTestId('drive-start').click();
    const card = page.getByTestId('hazard-card');
    await expect(card).toHaveAttribute('data-level', 'WARNING', { timeout: 40_000 });
    await expect(page.getByTestId('hazard-distance')).toBeVisible();
    await expect(page.getByTestId('queue-line')).toContainText('Queue moving towards you');
    await page.getByTestId('why-button').click();
    const sheet = page.getByRole('dialog', { name: 'Why this alert?' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('D(v) = v');
    await expect(sheet).toContainText('t* = gap / (v - w)');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  });

  test('CRITICAL shows the red edge', async ({ page }) => {
    await page.goto('/drive?speed=6');
    await page.getByTestId('drive-start').click();
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-level', 'CRITICAL', {
      timeout: 40_000,
    });
    await expect(page.getByTestId('critical-edge')).toBeVisible();
    await expect(page.getByTestId('announce')).toContainText('Brake now');
  });

  test('Stop returns to the idle screen', async ({ page }) => {
    await page.goto('/drive?speed=2');
    await page.getByTestId('drive-start').click();
    await page.getByTestId('drive-stop').click();
    await expect(page.getByTestId('drive-start')).toBeVisible();
    await expect(page.getByTestId('hazard-card')).toHaveAttribute('data-state', 'idle');
  });

  test('language toggle switches the driver text to Hindi', async ({ page }) => {
    await page.goto('/drive');
    await page.getByTestId('lang-hi').click();
    await expect(page.getByTestId('drive-start')).toContainText('डेमो ड्राइव शुरू करें');
    await expect(page.getByTestId('fog-report')).toContainText('यहाँ घना कोहरा');
    await page.getByTestId('lang-en').click();
    await expect(page.getByTestId('drive-start')).toContainText('Start demo drive');
  });

  test('"Dense fog here" confirms the report', async ({ page }) => {
    await page.goto('/drive');
    await page.getByTestId('fog-report').click();
    await expect(page.getByTestId('toast')).toContainText('Dense fog noted');
  });

  test('the palette button switches to the night palette and back to day', async ({ page }) => {
    await page.goto('/drive');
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

  test('has no horizontal scroll in portrait or landscape', async ({ page }) => {
    await page.goto('/drive');
    for (const size of [
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      await page.setViewportSize(size);
      await expect(page.getByTestId('drive-start')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
