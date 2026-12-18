import { expect, test } from '@playwright/test';

/**
 * Control Room flows. The page is served at /control once the lead wires the route to
 * features/control/ControlRoomPage. `?mock=1` runs a scripted scenario (no backend, flagged
 * SIMULATED) and `style=blank` swaps the satellite tiles for a plain background so the pixels and
 * the timing are deterministic offline; without them the same flows run against the real backend.
 * The same script is reused to record the demo video (E2E_VIDEO=1).
 * Remove `test` below when the route is wired.
 */
const URL = '/control?mock=1&style=blank';

test.describe('control room', () => {
  test(true, 'enable once /control renders ControlRoomPage');

  test('shows the corridor, KPIs and the connection state', async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'test-highway-b');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('conn-chip')).toContainText('Scripted demo feed');
    await expect(page.getByTestId('kpi-vehicles-value')).not.toHaveText('0', { timeout: 15_000 });
    await expect(page.getByTestId('provenance')).toContainText('SIMULATED');
  });

  test('a stopped vehicle raises a hazard, a warning wave and an incident', async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-hazards', '1', {
      timeout: 45_000,
    });
    await expect(page.getByTestId('kpi-hazards-value')).toHaveText('1');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-waves', /[1-9]/);
    const item = page.getByTestId('incident-item').first();
    await expect(item).toContainText('km 3.0');
    await expect(item).toContainText('SIMULATED');
    await expect(page.getByTestId('fog-category')).toHaveText('Dense fog');
  });

  test('switching corridor flies to Yamuna Expressway and restarts the feed', async ({ page }) => {
    await page.goto(URL);
    await page.getByTestId('corridor-yamuna-exp').click();
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'yamuna-exp');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Yamuna Expressway');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-hazards', '1', {
      timeout: 45_000,
    });
  });

  test('map style and follow toggles are keyboard operable', async ({ page }) => {
    await page.goto(URL);
    const light = page.getByTestId('style-light');
    await light.focus();
    await page.keyboard.press('Enter');
    await expect(light).toHaveAttribute('aria-checked', 'true');
    const follow = page.getByTestId('follow-toggle');
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
  });

  test('clicking an incident moves the camera to it and stops following', async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('incident-item').first()).toBeVisible({ timeout: 45_000 });
    await page.getByTestId('incident-item').first().click();
    await expect(page.getByTestId('follow-toggle')).toHaveAttribute('aria-pressed', 'false');
  });
});
