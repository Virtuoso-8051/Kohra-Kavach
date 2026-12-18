import { expect, test, type Page } from '@playwright/test';

/**
 * Control Room flows. `?mock=1` runs a scripted scenario (no backend, flagged SIMULATED, kept for
 * tests only) and `style=blank` swaps the satellite tiles for a plain background so pixels and
 * timing are deterministic offline. The same script is reused to record the demo video (E2E_VIDEO=1).
 */
const URL = '/control?mock=1&style=blank';

const RUN = {
  runId: 'scenario-e2e0001',
  kind: 'SCENARIO',
  status: 'RUNNING',
  startedMs: Date.now(),
  progress: 0.4,
};

type Win = {
  __kkControlStore: { getState(): Record<string, (...a: unknown[]) => void> };
  __kkControlMap: { getZoom(): number; getPitch(): number };
};

async function waitForHazard(page: Page) {
  await expect(page.getByTestId('control-map')).toHaveAttribute('data-hazards', '1', {
    timeout: 60_000,
  });
}

test.describe('control room', () => {
  test('shows the corridor, KPIs and the connection state', async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'test-highway-b');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('kpi-vehicles-value')).not.toHaveText('0', { timeout: 15_000 });
    await expect(page.getByTestId('provenance')).toContainText('SIMULATED');
    for (const id of ['test-highway-b', 'zone-street', 'yamuna-exp']) {
      await expect(page.getByTestId(`corridor-${id}`)).toBeVisible();
    }
  });

  test('a stopped vehicle raises a hazard, a warning wave and an incident', async ({ page }) => {
    await page.goto(URL);
    await waitForHazard(page);
    await expect(page.getByTestId('kpi-hazards-value')).toHaveText('1');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-waves', /[1-9]/);
    const item = page.getByTestId('incident-item').first();
    await expect(item).toContainText(/km \d\.\d/);
    await expect(item).toContainText('SIMULATED');
    await expect(page.getByTestId('fog-category')).toHaveText('Dense fog');
  });

  test('switching corridor flies to Yamuna Expressway and restarts the feed', async ({ page }) => {
    await page.goto(URL);
    await page.getByTestId('corridor-yamuna-exp').click();
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'yamuna-exp');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Yamuna Expressway');
    await waitForHazard(page);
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

  test('an incident card flies the camera to the queue and stops auto-follow', async ({ page }) => {
    await page.goto(URL);
    await waitForHazard(page);
    const before = await page.evaluate(() => (window as unknown as Win).__kkControlMap.getZoom());
    await page.getByTestId('incident-item').first().click();
    await expect(page.getByTestId('incident-item').first()).toHaveAttribute(
      'data-selected',
      'true',
    );
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-follow', 'off');
    await expect
      .poll(() => page.evaluate(() => (window as unknown as Win).__kkControlMap.getZoom()), {
        timeout: 15_000,
      })
      .toBeGreaterThan(before + 0.5);
  });

  test('chasing a vehicle tilts the camera heading-up; Stop releases it', async ({ page }) => {
    await page.goto(URL);
    await waitForHazard(page);
    await page.evaluate(() =>
      (window as unknown as Win).__kkControlStore.getState().selectVehicle?.('mock-a-13'),
    );
    await expect(page.getByTestId('vehicle-card')).toBeVisible();
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-follow', 'vehicle');
    await expect
      .poll(() => page.evaluate(() => (window as unknown as Win).__kkControlMap.getPitch()), {
        timeout: 20_000,
      })
      .toBeGreaterThan(60);
    await page.getByTestId('vehicle-stop').click();
    await expect(page.getByTestId('vehicle-card')).toHaveCount(0);
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-follow', 'off');
  });

  test('the timeline replays recent history and returns to live', async ({ page }) => {
    await page.goto(URL);
    await waitForHazard(page);
    const range = page.getByTestId('timeline-range');
    await expect(range).toBeEnabled({ timeout: 20_000 });
    await range.fill('0');
    await expect(page.getByTestId('timeline')).toHaveAttribute('data-mode', 'replay');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-mode', 'replay');
    await expect(page.getByTestId('timeline-label')).toContainText('-');
    await page.getByTestId('timeline-live').click();
    await expect(page.getByTestId('timeline')).toHaveAttribute('data-mode', 'live');
    await expect(page.getByTestId('timeline-label')).toHaveText('LIVE');
  });

  test('Run Ghost Fleet starts the preset and shows its progress', async ({ page }) => {
    let posted = '';
    await page.route('**/v1/scenarios', async (route) => {
      posted = route.request().postData() ?? '';
      await route.fulfill({ status: 202, json: RUN });
    });
    await page.route('**/v1/runs/*', (route) => route.fulfill({ json: RUN }));
    await page.goto(URL);
    await page.getByTestId('ghost-run').click();
    await expect(page.getByTestId('ghost-progress')).toBeVisible();
    expect(JSON.parse(posted)).toEqual({ preset: 'demo' });
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'yamuna-exp');
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  });

  test('a 409 follows the fleet that is already running', async ({ page }) => {
    await page.route('**/v1/scenarios', (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: 'run_in_progress',
          message:
            'Another SCENARIO run is active (scenario-e2e0001). Poll GET /v1/runs/scenario-e2e0001.',
        },
      }),
    );
    await page.route('**/v1/runs/*', (route) => route.fulfill({ json: RUN }));
    await page.goto(URL);
    await page.getByTestId('ghost-run').click();
    await expect(page.getByTestId('ghost-progress')).toContainText('already running');
  });

  test('stays tidy across reloads: panel sections never overlap, nothing overflows', async ({
    page,
  }) => {
    for (let i = 0; i < 3; i++) {
      await page.goto(URL);
      await waitForHazard(page);
      const overlaps = await page.evaluate(() => {
        const aside = document.querySelector('aside[aria-label="Corridor status"]')!;
        const rects = [...aside.children].map((c) => c.getBoundingClientRect());
        const out: number[] = [];
        for (let k = 1; k < rects.length; k++) {
          if (rects[k]!.top < rects[k - 1]!.bottom - 1) out.push(k);
        }
        return {
          out,
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
        };
      });
      expect(overlaps.out).toEqual([]);
      expect(overlaps.sw).toBeLessThanOrEqual(overlaps.cw + 1);
      await page.reload();
    }
  });
});
