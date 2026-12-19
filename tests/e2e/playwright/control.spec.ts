import { expect, test, type Page } from '@playwright/test';

/**
 * Control Room flows. `?mock=1` runs the scripted test feed (phones in the nodal zone, a virtual
 * fleet on the Yamuna Expressway) and `style=blank` swaps the map tiles for a plain background so
 * pixels and timing are deterministic offline. `fleetApi` keeps the test feed but sends the Ghost
 * Fleet toggle to the (intercepted) API. Reused to record the demo video (E2E_VIDEO=1).
 */
const URL = '/control?mock=1&style=blank';

const RUN = {
  runId: 'sc-202612200000-e2e00001',
  kind: 'SCENARIO',
  status: 'RUNNING',
  startedMs: Date.now(),
  progress: 0.4,
};

type Win = {
  __kkControlStore: { getState(): Record<string, (...a: unknown[]) => void> };
  __kkControlMap: { getZoom(): number; getPitch(): number };
};

async function onYamunaWithHazard(page: Page) {
  await page.getByTestId('view-yamuna').click();
  await expect(page.getByTestId('control-map')).toHaveAttribute('data-hazards', /[1-9]/, {
    timeout: 60_000,
  });
}

test.describe('control room', () => {
  test('opens on the nodal zone with live dots and the protected count', async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-view', 'zone');
    await expect(page.getByTestId('zone-title')).toContainText('Nodal officer');
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('kpi-vehicles-value')).not.toHaveAttribute('data-value', '0', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('legend')).toContainText('Ghost Fleet virtual vehicles');
    await expect(page.locator('[data-badge="SIMULATED"]')).toHaveCount(0);
  });

  test('the virtual fleet queues behind a stop: hazard, warning wave, accident chain', async ({
    page,
  }) => {
    await page.goto(URL);
    await onYamunaWithHazard(page);
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-waves', /[1-9]/, {
      timeout: 30_000,
    });
    const accident = page.locator('[data-testid="incident-item"][data-accident]').first();
    await expect(accident).toContainText('Suspected accident', { timeout: 30_000 });
    await expect(page.getByTestId('chip-dispatched').first()).toHaveAttribute(
      'data-state',
      /done|current/,
      { timeout: 30_000 },
    );
    await expect(page.getByTestId('dispatch-note').first()).toContainText('demo routing');
    await expect(page.getByTestId('virtual-tag').first()).toBeVisible();
    await expect(page.getByTestId('fog-category')).toHaveText('Dense fog');
  });

  test('map style and auto-follow toggles are keyboard operable', async ({ page }) => {
    await page.goto(URL);
    const light = page.getByTestId('style-light');
    await light.focus();
    await page.keyboard.press('Enter');
    await expect(light).toHaveAttribute('aria-checked', 'true');
    const follow = page.getByTestId('follow-toggle');
    await expect(follow).toHaveAttribute('title', 'Camera flies to each new hazard');
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
  });

  test('an incident card flies the camera to the queue', async ({ page }) => {
    await page.goto(URL);
    await onYamunaWithHazard(page);
    await page.getByTestId('follow-toggle').click();
    await page.waitForTimeout(3500);
    const before = await page.evaluate(() => (window as unknown as Win).__kkControlMap.getZoom());
    await page.getByTestId('incident-item').first().click();
    await expect(page.getByTestId('incident-item').first()).toHaveAttribute(
      'data-selected',
      'true',
    );
    await expect
      .poll(() => page.evaluate(() => (window as unknown as Win).__kkControlMap.getZoom()), {
        timeout: 15_000,
      })
      .toBeGreaterThan(before + 0.5);
  });

  test('chasing a vehicle tilts the camera heading-up; Stop releases it', async ({ page }) => {
    await page.goto(URL);
    await onYamunaWithHazard(page);
    await page.evaluate(() =>
      (window as unknown as Win).__kkControlStore.getState().selectVehicle?.('mock-phone-y1'),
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

  test('one toggle: Run Ghost Fleet starts the preset, Stop Ghost Fleet stops it', async ({
    page,
  }) => {
    let posted = '';
    let stopped = false;
    await page.route('**/v1/scenarios', async (route) => {
      posted = route.request().postData() ?? '';
      await route.fulfill({ status: 202, json: RUN });
    });
    await page.route('**/v1/runs/*/stop', async (route) => {
      stopped = true;
      await route.fulfill({ status: 202, json: RUN });
    });
    await page.route(/\/v1\/runs\/[^/]+$/, (route) =>
      route.fulfill({ json: stopped ? { ...RUN, status: 'SUCCEEDED', progress: 1 } : RUN }),
    );
    await page.goto(`${URL}&fleetApi=1`);
    const btn = page.getByTestId('ghost-run');
    await expect(btn).toHaveText(/Run Ghost Fleet/);
    await btn.click();
    await expect(page.getByTestId('ghost-progress')).toBeVisible();
    expect(JSON.parse(posted)).toEqual({ preset: 'demo' });
    await expect(page.getByTestId('control-page')).toHaveAttribute('data-view', 'yamuna');
    await expect(btn).toHaveText(/Stop Ghost Fleet/);
    await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    await btn.click();
    await expect(page.getByTestId('ghost-stopped')).toBeVisible({ timeout: 15_000 });
    expect(stopped).toBe(true);
    await expect(btn).toHaveText(/Run Ghost Fleet/);
  });

  test('a 409 follows the fleet that is already running', async ({ page }) => {
    await page.route('**/v1/scenarios', (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: 'run_in_progress',
          message: `Another SCENARIO run is active (${RUN.runId}). Poll GET /v1/runs/${RUN.runId}.`,
        },
      }),
    );
    await page.route(/\/v1\/runs\/[^/]+$/, (route) => route.fulfill({ json: RUN }));
    await page.goto(`${URL}&fleetApi=1`);
    await page.getByTestId('ghost-run').click();
    await expect(page.getByTestId('ghost-progress')).toContainText('already running');
  });

  test('stays tidy across reloads: panel sections never overlap, nothing overflows', async ({
    page,
  }) => {
    for (let i = 0; i < 3; i++) {
      await page.goto(URL);
      await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true', {
        timeout: 30_000,
      });
      const overlaps = await page.evaluate(() => {
        const aside = document.querySelector('aside[aria-label="Nodal officer panel"]')!;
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
