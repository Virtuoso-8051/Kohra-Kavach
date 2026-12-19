import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Fog Lab flows. Both simulations run in a Web Worker; the counters come from the recorded
 * collision events, so the assertions below are deterministic for a given seed. The same script
 * is reused to record the demo video (E2E_VIDEO=1). Screenshots for the design check are written
 * when KK_SHOT_DIR is set.
 */
const shotDir = process.env.KK_SHOT_DIR;

async function ready(page: Page): Promise<void> {
  await page.goto('/lab');
  await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'ready', {
    timeout: 45_000,
  });
}

/** Jump to the end of the simulated 200 s and pause, so counters show the final outcome. */
async function seekToEnd(page: Page): Promise<void> {
  await page.getByTestId('play-toggle').click(); // pause if playing
  const scrub = page.getByTestId('scrub');
  const max = await scrub.getAttribute('max');
  await scrub.fill(String(max));
  await expect(page.getByTestId('clock')).toHaveText('3:20');
}

/** Scoreboard numbers ease to their value; data-value always holds the exact one. */
const num = async (page: Page, id: string): Promise<number> =>
  Number(await page.getByTestId(id).getAttribute('data-value'));

test.describe('fog lab', () => {
  test('renders the split screen, plays, and counts crashes without vs with Kavach', async ({
    page,
  }) => {
    await ready(page);
    await expect(page.getByTestId('pane-without')).toContainText('Without Kohra Kavach');
    await expect(page.getByTestId('pane-with')).toContainText('With Kohra Kavach');
    await expect(page.getByTestId('pane-with')).toContainText('100% of vehicles run Kavach');
    await expect(page.getByTestId('pane-without')).toContainText('SIMULATED');
    await expect(page.getByTestId('canvas-with').locator('canvas')).toBeVisible();
    await expect(page.getByTestId('canvas-without').locator('canvas')).toBeVisible();
    // Each side has its synchronized strip map; the film has moved to the home page.
    await expect(page.getByTestId('map-without')).toBeVisible();
    await expect(page.getByTestId('map-with')).toBeVisible();
    await expect(page.getByTestId('map-legend')).toContainText('Warned by Kavach');
    await expect(page.getByTestId('play-story')).toHaveCount(0);
    // Playback starts shortly before the truck stops, not in the warm-up.
    expect(Number(await page.getByTestId('lab-page').getAttribute('data-start'))).toBeGreaterThan(
      10,
    );

    // Time runs, then the pile-up appears on the left but not on the right.
    await page.getByTestId('rate-4').click();
    await expect(page.getByTestId('rate-4')).toHaveAttribute('aria-checked', 'true');
    await expect
      .poll(async () => Number(await page.getByTestId('lab-page').getAttribute('data-time')), {
        timeout: 15_000,
      })
      .toBeGreaterThan(15);

    await seekToEnd(page);
    const without = await num(page, 'without-collisions');
    const withK = await num(page, 'with-collisions');
    expect(without).toBeGreaterThanOrEqual(10);
    expect(withK).toBeLessThanOrEqual(4);
    expect(await num(page, 'without-involved')).toBeGreaterThan(await num(page, 'with-involved'));
    // Only the right-hand side warns anyone, and warned drivers reach the queue slower.
    expect(await num(page, 'without-warned')).toBe(0);
    expect(await num(page, 'with-warned')).toBeGreaterThan(50);
    expect(await num(page, 'with-arrival')).toBeLessThan(await num(page, 'without-arrival'));
    await expect(page.getByTestId('timeline-marks')).toHaveAttribute(
      'data-without',
      String(without),
    );
    await expect(page.getByTestId('headline-text')).toHaveText(`${without - withK} fewer crashes`);
    await expect(page.getByTestId('headline')).toContainText('SIMULATED');
  });

  test('sliders re-run the simulation and change the counters', async ({ page }) => {
    await ready(page);
    // Adoption 0: both sides are the same simulation.
    await page.getByTestId('slider-adoption').fill('0');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'running');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'ready', {
      timeout: 45_000,
    });
    await seekToEnd(page);
    expect(await num(page, 'with-collisions')).toBe(await num(page, 'without-collisions'));
    await expect(page.getByTestId('headline-text')).toHaveText('No difference yet');

    // 300 m visibility (moderate fog, near-clear air for the model): nobody crashes.
    await page.getByTestId('slider-visibility').fill('300');
    await expect(page.getByTestId('fog-readout')).toContainText('Moderate fog');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'running');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'ready', {
      timeout: 45_000,
    });
    await seekToEnd(page);
    expect(await num(page, 'without-collisions')).toBe(0);
    expect(await num(page, 'with-collisions')).toBe(0);

    // A new seed changes the run.
    await page.getByTestId('seed-input').fill('11');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-seed', '11');
  });

  test('playback controls: pause, scrub, restart, camera and reveal toggles', async ({ page }) => {
    await ready(page);
    const time = async () => Number(await page.getByTestId('lab-page').getAttribute('data-time'));
    await page.getByTestId('play-toggle').click();
    await expect(page.getByTestId('play-toggle')).toHaveAttribute('aria-label', 'Play');
    const paused = await time();
    await page.waitForTimeout(500);
    expect(await time()).toBe(paused);

    await page.getByTestId('scrub').fill('42');
    await expect.poll(time).toBeCloseTo(42, 0);
    await page.getByTestId('first-impact').click();
    await expect(page.getByTestId('play-toggle')).toHaveAttribute('aria-label', 'Pause');
    await page.getByTestId('restart').click();
    await expect.poll(time).toBeLessThan(20);
    expect(await time()).toBeGreaterThanOrEqual(13);

    await page.getByTestId('camera-orbit').click();
    await expect(page.getByTestId('camera-orbit')).toHaveAttribute('aria-checked', 'true');
    // "See through fog" is on by default; switching it off shows the true fog from the road.
    const see = page.getByTestId('see-through');
    await expect(see).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('fog-note-without')).toContainText('Fog thinned for you');
    await page.getByTestId('camera-drone').click();
    await see.click();
    await expect(see).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('fog-note-without')).toContainText('True fog: 30 m');
    await expect(page.getByTestId('camera-chase')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('rate-8').click();
    await expect(page.getByTestId('rate-8')).toHaveAttribute('aria-checked', 'true');
  });

  test('presets, the fog-speed control and the reason for the outcome', async ({ page }) => {
    await ready(page);
    const rerun = async () => {
      await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'running');
      await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'ready', {
        timeout: 45_000,
      });
    };
    // Default: dense fog, drivers out-run their sight; the AWS average for the same setting is shown.
    await expect(page.getByTestId('preset-dense')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('why')).toHaveAttribute('data-tone', 'danger');
    await expect(page.getByTestId('why-headline')).toHaveText(
      'At 61 km/h a driver needs 43 m to stop; visibility is 30 m.',
    );
    await expect(page.getByTestId('why-mc')).toContainText('17.4');
    await expect(page.getByTestId('why-mc')).toContainText('1.5');

    // 40 m: still a pile-up without Kavach, and the page says why.
    await page.getByTestId('slider-visibility').fill('40');
    await rerun();
    await expect(page.getByTestId('slider-visibility-value')).toHaveText('40 m');
    await expect(page.getByTestId('slider-speed-value')).toHaveText('74 km/h');
    await expect(page.getByTestId('why-headline')).toHaveText(
      'At 74 km/h a driver needs 58 m to stop; visibility is 40 m.',
    );
    await expect(page.getByTestId('why-verdict')).toContainText('18 m short');
    await expect(page.getByTestId('why-outcome')).toHaveText(
      'This run: 16 collisions without Kohra Kavach, 4 with.',
    );
    await expect(page.getByTestId('why-mc')).toContainText('6.9');
    await seekToEnd(page);
    expect(await num(page, 'without-collisions')).toBe(16);
    expect(await num(page, 'with-collisions')).toBe(4);

    // Careful drivers (the safe speed): they can stop within what they see.
    await page.getByTestId('slider-speed').fill('1');
    await rerun();
    await expect(page.getByTestId('why')).toHaveAttribute('data-tone', 'safe');
    await expect(page.getByTestId('why-verdict')).toHaveText(
      'At this speed drivers can stop within what they can see.',
    );
    await expect(page.getByTestId('why-mc')).toHaveAttribute('data-grid', 'no');
    await page.getByTestId('speed-calibrated').click();
    await rerun();
    await expect(page.getByTestId('why-mc')).toHaveAttribute('data-grid', 'yes');

    // Light fog preset: nobody crashes, and the page says so.
    await page.getByTestId('preset-light').click();
    await rerun();
    await expect(page.getByTestId('slider-visibility-value')).toHaveText('150 m');
    await expect(page.getByTestId('why-verdict')).toHaveText(
      'At this speed drivers can stop within what they can see.',
    );
    await expect(page.getByTestId('why-outcome')).toHaveText(
      'This run: no collisions on either side.',
    );
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true });
      await page.getByTestId('preset-dense').click();
      await rerun();
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.getByTestId('play-toggle').click();
      await page.getByTestId('scrub').fill('45');
      await page.waitForTimeout(1500);
      await page.screenshot({ path: join(shotDir, 'v5-lab-sim.png') });
    }
  });

  test('phone: both sides stack and the controls open as a bottom sheet', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await ready(page);
    await expect(page.getByTestId('phone-bar')).toBeVisible();
    await expect(page.getByTestId('controls-sheet')).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('slider-visibility')).not.toBeVisible();
    await page.getByTestId('open-controls').click();
    await expect(page.getByTestId('controls-sheet')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('slider-visibility')).toBeVisible();
    await page.getByTestId('preset-fog').click();
    await expect(page.getByTestId('slider-visibility-value')).toHaveText('50 m');
    await page.getByTestId('close-controls').click();
    await expect(page.getByTestId('controls-sheet')).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('lab-page')).toHaveAttribute('data-status', 'ready', {
      timeout: 45_000,
    });
    await page.getByTestId('m-play').click();
    await expect(page.getByTestId('m-play')).toHaveAttribute('aria-label', 'Play');
    // No horizontal scrolling on a phone.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  });

  test('Monte Carlo tab shows the real 16,800-run AWS result, and can recompute in the browser', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    // No backend: the saved AWS result must still be there.
    await page.route('**/config.json', (route) =>
      route.fulfill({ status: 404, body: 'not found' }),
    );
    await page.goto('/lab');
    await page.getByTestId('tab-montecarlo').click();
    await expect(page.getByTestId('mc-aws-disabled')).toContainText('not configured');
    await expect(page.getByTestId('mc-run-aws')).toBeDisabled();
    const chart = page.getByTestId('mc-chart');
    await expect(chart).toBeVisible();
    await expect(page.getByTestId('mc-source')).toHaveAttribute('data-source', 'aws');
    await expect(page.getByTestId('mc-source')).toContainText(
      '16,800 simulated pile-ups on AWS Step Functions',
    );
    await expect(page.getByTestId('mc-source')).toContainText('mc-202612181039-3effa0ce');
    await expect(chart).toHaveAttribute('data-series', '4');
    await expect(chart).toHaveAttribute('data-points', '7');
    await expect(page.getByTestId('mc-headline')).toContainText('17.4');
    await expect(page.getByTestId('mc-headline')).toContainText('1.46');
    await expect(chart.locator('.recharts-wrapper')).toBeVisible();
    await expect(page.getByTestId('mc-table')).toContainText('V = 30 m');
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true });
      await page.waitForTimeout(2800);
      await page.screenshot({ path: join(shotDir, 'v2-lab-monte-carlo.png') });
    }

    // The same engine, a small grid, in a Web Worker.
    await page.getByTestId('mc-source-browser').click();
    await expect(page.getByTestId('mc-source')).toHaveAttribute('data-source', 'browser', {
      timeout: 90_000,
    });
    await expect(page.getByTestId('mc-source')).toContainText('Computed in your browser');
    await expect(chart).toHaveAttribute('data-series', '2');
    await expect(chart).toHaveAttribute('data-points', '4');
  });

  /** A small valid MonteCarloAggregate for the mocked API (means fall with adoption). */
  function fakeAggregate() {
    const summary = (mean: number) => ({
      n: 200,
      mean,
      median: mean,
      ciLow: mean * 0.9,
      ciHigh: mean * 1.1,
    });
    const metrics = (mean: number) => ({
      collisions: summary(mean),
      vehiclesInvolved: summary(mean),
      maxChainLength: summary(mean / 2),
      highEnergyCollisions: summary(mean / 2),
      meanSpeedAtTailArrivalMps: summary(10),
    });
    const paired = (rel: number) => ({
      n: 200,
      baselineMean: 20,
      meanDiff: 20 * rel,
      ciLow: 20 * rel - 1,
      ciHigh: 20 * rel + 1,
      relativeChange: rel,
      relCiLow: rel - 0.05,
      relCiHigh: rel + 0.05,
    });
    const configs = [30, 50].flatMap((v) =>
      [0, 0.5, 1].map((a) => ({
        configKey: `p${a * 100}-v${v}-k20`,
        adoption: a,
        visibilityM: v,
        densityVehPerKmPerLane: 20,
        lanes: 3,
        roadLengthM: 6000,
        runs: 200,
        metrics: metrics(20 * (1 - 0.9 * a) * (v === 30 ? 1 : 0.4)),
        vsBaseline:
          a === 0
            ? null
            : (() => {
                const p = paired(-0.9 * a);
                return {
                  collisions: p,
                  vehiclesInvolved: p,
                  maxChainLength: p,
                  highEnergyCollisions: p,
                  meanSpeedAtTailArrivalMps: p,
                };
              })(),
        deltaV: { count: 10, meanMps: 5, p50Mps: 5, p90Mps: 9, maxMps: 12, highEnergyShare: 0.2 },
      })),
    );
    return { resamples: 1000, confidence: 0.95, seed: 0, highEnergyDeltaVMps: 8.33, configs };
  }

  test('Monte Carlo against a live API: start, poll, load the AWS result', async ({ page }) => {
    const apiBase = 'https://api.test.invalid';
    await page.route('**/config.json', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          stage: 'test',
          region: 'ap-south-1',
          iotEndpoint: 'abcdefghij-ats.iot.ap-south-1.amazonaws.com',
          identityPoolId: 'ap-south-1:3d9eed8f-21f4-c847-b41b-e6b6bbbac32d',
          apiBaseUrl: apiBase,
          mapStyleUrl: 'https://maps.test.invalid/style.json',
        }),
      }),
    );
    let polls = 0;
    await page.route(`${apiBase}/**`, async (route) => {
      const url = new URL(route.request().url());
      const json = (status: number, body: unknown) =>
        route.fulfill({
          status,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
          body: JSON.stringify(body),
        });
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': 'GET,POST,OPTIONS',
          },
        });
      }
      if (url.pathname === '/v1/montecarlo') {
        return json(202, {
          runId: 'mc-test-0001',
          kind: 'MONTE_CARLO',
          status: 'RUNNING',
          startedMs: 1_766_000_000_000,
        });
      }
      if (url.pathname === '/v1/runs/mc-test-0001') {
        polls++;
        return json(200, {
          runId: 'mc-test-0001',
          kind: 'MONTE_CARLO',
          status: polls > 1 ? 'SUCCEEDED' : 'RUNNING',
          startedMs: 1_766_000_000_000,
          progress: 0.5,
        });
      }
      if (url.pathname === '/v1/runs/mc-test-0001/result') {
        return json(200, {
          runId: 'mc-test-0001',
          completedRuns: 16800,
          aggregate: fakeAggregate(),
        });
      }
      return json(404, { error: 'not_found', message: 'No such route' });
    });
    await page.goto('/lab');
    await page.getByTestId('tab-montecarlo').click();
    await expect(page.getByTestId('mc-chart')).toBeVisible({ timeout: 90_000 });
    await page.getByTestId('mc-run-aws').click();
    await expect(page.getByTestId('mc-aws-progress')).toBeVisible();
    await expect(page.getByTestId('mc-source')).toHaveAttribute('data-source', 'aws', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('mc-source')).toContainText(
      '16,800 simulated pile-ups on AWS Step Functions',
    );
    await expect(page.getByTestId('mc-chart')).toHaveAttribute('data-series', '2');
    expect(polls).toBeGreaterThan(1);
  });

  test('Monte Carlo keeps the saved AWS chart when a new run is refused', async ({ page }) => {
    const apiBase = 'https://api.test.invalid';
    await page.route('**/config.json', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          stage: 'test',
          region: 'ap-south-1',
          iotEndpoint: 'abcdefghij-ats.iot.ap-south-1.amazonaws.com',
          identityPoolId: 'ap-south-1:3d9eed8f-21f4-c847-b41b-e6b6bbbac32d',
          apiBaseUrl: apiBase,
          mapStyleUrl: 'https://maps.test.invalid/style.json',
        }),
      }),
    );
    await page.route(`${apiBase}/**`, (route) =>
      route.fulfill({
        status: route.request().method() === 'OPTIONS' ? 204 : 401,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': '*',
          'access-control-allow-methods': 'GET,POST,OPTIONS',
        },
        body:
          route.request().method() === 'OPTIONS'
            ? ''
            : JSON.stringify({
                error: 'demo_key_required',
                message: 'A valid demo key is required.',
              }),
      }),
    );
    await page.goto('/lab');
    await page.getByTestId('tab-montecarlo').click();
    await expect(page.getByTestId('mc-chart')).toBeVisible({ timeout: 90_000 });
    await page.getByTestId('mc-run-aws').click();
    await expect(page.getByTestId('mc-aws-unavailable')).toContainText('needs a valid demo key');
    await expect(page.getByTestId('mc-aws-unavailable')).toContainText(
      'Showing the saved AWS result',
    );
    await expect(page.getByTestId('mc-source')).toHaveAttribute('data-source', 'aws');
    await expect(page.getByTestId('mc-chart')).toHaveAttribute('data-series', '4');
  });

  test('Parameters & Sources lists the registry and filters it', async ({ page }) => {
    await page.goto('/lab');
    await page.getByTestId('open-params').click();
    await expect(page.getByTestId('params-tab')).toBeVisible();
    const count = page.getByTestId('params-count');
    await expect(count).toContainText('parameters');
    const total = Number((await count.innerText()).match(/of (\d+)/)![1]);
    expect(total).toBeGreaterThan(100);
    await page.getByTestId('params-filter').fill('reaction');
    await expect(count).not.toContainText(`${total} of ${total}`);
    await expect(page.getByTestId('params-tab').locator('tbody tr').first()).toContainText(
      'reaction',
    );
    await page.getByTestId('params-kind').selectOption('LITERATURE');
    await expect(page.getByTestId('params-tab').locator('tbody tr').first()).toContainText(
      'LITERATURE',
    );
    await page.getByTestId('params-filter').fill('zzzzqq');
    await expect(page.getByTestId('params-tab')).toContainText('No parameter matches');
  });

  test('reduced motion starts paused on a static mid-pile-up frame', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ready(page);
    await expect(page.getByTestId('play-toggle')).toHaveAttribute('aria-label', 'Play');
    const t = await page.getByTestId('lab-page').getAttribute('data-time');
    expect(Number(t)).toBeGreaterThan(5);
    expect(await num(page, 'without-collisions')).toBeGreaterThan(0);
  });

  test('crashes avoided counter and camera presets', async ({ page }) => {
    await ready(page);
    for (const id of ['chase', 'overhead', 'orbit', 'drone']) {
      await page.getByTestId(`camera-${id}`).click();
      await expect(page.getByTestId(`camera-${id}`)).toHaveAttribute('aria-checked', 'true');
    }
    await seekToEnd(page);
    const avoided = Number(await page.getByTestId('avoided').getAttribute('data-value'));
    expect(avoided).toBe(
      (await num(page, 'without-collisions')) - (await num(page, 'with-collisions')),
    );
    expect(avoided).toBeGreaterThan(8);
  });
});
