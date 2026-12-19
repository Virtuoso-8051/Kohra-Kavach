import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Live Drive mode with a mocked GPS drive on Test Highway B (southbound), using the in-page
 * loopback broker (?transport=loopback) so no AWS connection is needed. The clock-sync and
 * recordings APIs and the S3 upload are mocked at the network layer.
 */
test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  permissions: ['geolocation'],
  geolocation: { latitude: 25.577627, longitude: 85.127336, accuracy: 5 },
});

// Southbound carriageway vertices 1 -> 2 (OSM-derived corridor geometry), about 1.37 km.
const A = { lat: 25.577627, lon: 85.127336 };
const B = { lat: 25.565636, lon: 85.123836 };
const S3_URL = 'https://kk-e2e-bucket.s3.ap-south-1.amazonaws.com/';

async function mockBackend(page: Page): Promise<{ presigns: number[]; uploads: number }> {
  const seen = { presigns: [] as number[], uploads: 0 };
  await page.route('**/v1/time', (route) =>
    route.fulfill({
      json: { serverMs: Date.now() },
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  await page.route('**/v1/recordings/*/chunks', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { seq: number };
    seen.presigns.push(body.seq);
    await route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: {
        url: S3_URL,
        fields: {
          key: `recordings/e2e/${body.seq}.ndjson`,
          'Content-Type': 'application/x-ndjson',
        },
        key: `recordings/e2e/${body.seq}.ndjson`,
        expiresMs: Date.now() + 300_000,
      },
    });
  });
  await page.route(`${S3_URL}**`, (route) => {
    seen.uploads++;
    return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });
  return seen;
}

/** Drive from A towards B at about `mps`, one fix per second. */
async function drive(context: BrowserContext, page: Page, seconds: number, mps = 10) {
  const total = 1370;
  for (let i = 1; i <= seconds; i++) {
    const f = Math.min(1, (i * mps) / total);
    await context.setGeolocation({
      latitude: A.lat + (B.lat - A.lat) * f,
      longitude: A.lon + (B.lon - A.lon) * f,
      accuracy: 5,
    });
    await page.waitForTimeout(1000);
  }
}

test('live mode on test-highway-b: pre-flight, telemetry, sync, recording export and upload', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const seen = await mockBackend(page);
  // Test mode (admin): the only journeys that are recorded and uploaded.
  await page.goto('/drive?transport=loopback&dev=1');
  await page.getByTestId('drive-test-mode').click();

  const sheet = page.getByTestId('live-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-check="gps"]')).toHaveAttribute('data-state', 'ok');
  await expect(sheet.locator('[data-check="clock"]')).toHaveAttribute('data-state', 'ok');
  await expect(sheet.locator('[data-check="recorder"]')).toHaveAttribute('data-state', /ok|warn/);
  await expect(page.getByTestId('corridor-test-highway-b')).toBeAttached();
  await page.getByTestId('mode-FIELD').locator('..').click();
  await expect(page.getByTestId('live-start')).toBeEnabled();
  await page.getByTestId('live-start').click();

  await expect(page.getByTestId('drive-stop')).toBeVisible();
  await expect(page.getByTestId('live-badge')).toBeVisible();
  await expect(page.getByTestId('thresholds-badge')).toContainText('Demo thresholds');
  await expect(page.getByTestId('chip-rec')).toBeVisible();

  await drive(context, page, 8);
  const strip = page.getByTestId('live-strip');
  await expect(strip).toHaveAttribute('data-matched', 'yes');
  await expect
    .poll(async () => Number(await strip.getAttribute('data-telemetry')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId('speed-value')).not.toHaveText('0');

  await expect(page.getByTestId('drive-map')).toBeVisible();
  await expect(page.getByTestId('fog-report')).toHaveCount(0);
  // Sync lives in the recordings sheet, with its explanation.
  await page.getByTestId('recordings-open').click();
  await expect(page.getByTestId('recordings-sheet')).toContainText('Clapperboard');
  await page.getByTestId('sync').click();
  await expect(page.getByTestId('sync-flash')).toBeVisible();
  await page.keyboard.press('Escape');
  await drive(context, page, 2);
  await page.getByTestId('drive-stop').click();
  await expect(page.getByTestId('drive-start')).toBeVisible();
  await expect(page.getByTestId('toast')).toContainText('Saved');

  await page.getByTestId('recordings-open').click();
  const item = page.getByTestId('recordings-list').locator('li').first();
  await expect(item).toBeVisible();
  // Chunks upload in the background through the (mocked) presigned POST.
  await expect(item).toHaveAttribute('data-upload', 'ok', { timeout: 15_000 });
  expect(seen.presigns.length).toBeGreaterThanOrEqual(1);
  expect(seen.uploads).toBe(seen.presigns.length);

  const download = page.waitForEvent('download');
  await item.getByTestId('recording-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^kohra-kavach-.+-solo-.+\.ndjson$/);
  const lines = readFileSync((await file.path())!, 'utf8')
    .trimEnd()
    .split('\n')
    .map((l) => JSON.parse(l) as { type: string; dir?: string; topic?: string });
  expect(lines[0]!.type).toBe('header');
  const types = new Set(lines.map((l) => l.type));
  for (const t of ['gps', 'clock', 'sync', 'note']) expect(types.has(t)).toBe(true);
  expect(
    lines.some(
      (l) =>
        l.type === 'mqtt' && l.dir === 'OUT' && l.topic?.startsWith('kk/v1/tel/test-highway-b/'),
    ),
  ).toBe(true);
});

test('diag shows the pre-flight check and the recordings list', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/diag?transport=loopback');
  await page.getByTestId('diag-preflight-start').click();
  const pre = page.getByTestId('diag-preflight');
  await expect(pre.locator('[data-check="gps"]')).toHaveAttribute('data-state', 'ok');
  await expect(pre.locator('[data-check="storage"]')).toBeAttached();
  await expect(page.getByTestId('recordings-panel')).toBeVisible();
});

/** Review screenshots only when KK_SHOT_DIR is set (see screenshots.spec.ts). */
const SHOT_DIR = process.env.KK_SHOT_DIR;
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
}

type Loopback = {
  publish: (topic: string, payload: unknown, retain?: boolean) => void;
  setOnline: (on: boolean) => void;
};

/**
 * Other phones on the same carriageway, published into the in-page loopback broker (validated
 * against the core schemas on delivery): a stopped lead (telemetry + a STOPPED hazard report), a
 * moving vehicle ahead and one behind.
 */
async function publishOthers(
  page: Page,
  myChainageM: number,
  leadChainageM: number,
  report: boolean,
) {
  await page.evaluate(
    ({ me, lead, report }) => {
      const lb = (window as unknown as { __kkLoopback: Loopback }).__kkLoopback;
      const now = Date.now();
      const tel = (sid: string, chainageM: number, speedMps: number) => {
        const band = Math.floor(chainageM / 2000);
        lb.publish(`kk/v1/tel/test-highway-b/sb/${band}`, {
          v: 1,
          type: 'tel',
          sid,
          src: 'phone',
          corridor: 'test-highway-b',
          cw: 'sb',
          band,
          chainageM,
          lat: 25.57,
          lon: 85.126,
          speedMps,
          accelMps2: 0,
          headingDeg: 195,
          matchConf: 0.9,
          fogMode: true,
          demo: true,
          tMs: now,
        });
      };
      tel('s-e2e-lead-01', lead, 0);
      tel('s-e2e-ahead-1', Math.max(me + 40, lead - 140), 6);
      tel('s-e2e-behind1', Math.max(0, me - 90), 9);
      if (report) {
        const band = Math.floor(lead / 2000);
        lb.publish(`kk/v1/rep/test-highway-b/sb/${band}`, {
          v: 1,
          type: 'rep',
          eventId: '7e1c0000-0000-4000-8000-00000000e2e1',
          sid: 's-e2e-lead-01',
          src: 'phone',
          kind: 'STOPPED',
          corridor: 'test-highway-b',
          cw: 'sb',
          band,
          chainageM: lead,
          lat: 25.57,
          lon: 85.126,
          speedBeforeMps: 8,
          peakDecelMps2: 3.2,
          matchConf: 0.95,
          eventConf: 0.9,
          fogMode: true,
          demo: true,
          tDetectMs: now,
          seq: 0,
        });
      }
    },
    { me: myChainageM, lead: leadChainageM, report },
  );
}

test('live map: my vehicle, other Kohra Kavach vehicles from telemetry and the alert banner', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await mockBackend(page);
  // basemap: the real (config) map style when reachable; the map falls back to a blank style.
  await page.goto('/drive?transport=loopback&basemap=1&dev=1');
  await page.getByTestId('drive-test-mode').click();
  await expect(page.getByTestId('live-sheet').locator('[data-check="gps"]')).toHaveAttribute(
    'data-state',
    'ok',
  );
  await page.getByTestId('mode-FIELD').locator('..').click();
  await expect(page.getByTestId('live-start')).toBeEnabled();
  await page.getByTestId('live-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible();

  // Dense fog on the first bands (retained, like the backend's fog topic).
  await page.evaluate(() => {
    const lb = (window as unknown as { __kkLoopback: Loopback }).__kkLoopback;
    lb.publish(
      'kk/v1/fog/test-highway-b',
      {
        v: 1,
        type: 'fog',
        corridor: 'test-highway-b',
        tMs: Date.now(),
        bands: [0, 1, 2].map((band) => ({
          cw: 'sb',
          band,
          visibilityM: 120,
          uncertaintyM: 40,
          category: 'DENSE',
          confidence: 0.8,
          sources: ['METAR'],
        })),
        stations: [],
      },
      true,
    );
  });
  await drive(context, page, 4, 8);
  const strip = page.getByTestId('live-strip');
  await expect(strip).toHaveAttribute('data-matched', 'yes');
  await expect(strip).toHaveAttribute('data-cw', 'sb');
  const map = page.getByTestId('drive-map');
  await expect(map).toHaveAttribute('data-ready', 'yes');
  await expect(map).toHaveAttribute('data-follow', 'yes');
  await expect(page.getByTestId('map-me')).toBeVisible();

  // Other phones appear as dots; the stopped lead reports a hazard 330 m ahead.
  const me0 = Number(await strip.getAttribute('data-chainage'));
  const lead = me0 + 330;
  await publishOthers(page, me0, lead, true);
  const beacon = page.getByTestId('beacon');
  for (let i = 0; i < 10; i++) {
    const me = Number(await strip.getAttribute('data-chainage'));
    await publishOthers(page, me, lead, false);
    const f = Math.min(1, ((4 + i) * 8) / 1370);
    await context.setGeolocation({
      latitude: A.lat + (B.lat - A.lat) * f,
      longitude: A.lon + (B.lon - A.lon) * f,
      accuracy: 5,
    });
    await page.waitForTimeout(1000);
    if (i >= 2 && (await beacon.getAttribute('data-level')) === 'WARNING') break;
  }
  await expect(map).toHaveAttribute('data-vehicles', '3');
  await expect(page.locator('[data-testid="map-vehicle"][data-kind="stopped"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="map-vehicle"][data-kind="ahead"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="map-vehicle"][data-kind="behind"]')).toHaveCount(1);
  await expect(page.getByTestId('map-tail')).toBeVisible();
  await expect(page.getByTestId('map-tail')).toContainText('Stopped traffic');
  // One beacon: amber or red for the stopped lead, with the along-road distance inside.
  await expect(beacon).toHaveAttribute('data-cause', 'HAZARD');
  await expect(beacon).toHaveAttribute('data-tone', /AMBER|RED/);
  await expect(beacon).not.toHaveAttribute('data-level', 'NONE');
  await expect(page.getByTestId('beacon-distance')).toBeVisible();
  await expect(page.getByTestId('beacon-line')).toContainText(/Stopped vehicle|Slow|Brake/);
  await expect(strip).toHaveAttribute('data-nearby', '3');
  await expect(page.getByTestId('chip-fog')).toContainText('120');
  // Dense fog (120 m) limits the speed below the road limit: the safe speed is shown.
  await expect(page.getByTestId('safe-speed-kmh')).toHaveText('90');
  // "Why?" explains the colour rule and the safe speed with the numbers.
  await page.getByTestId('why-button').click();
  await expect(page.getByTestId('why-rules')).toContainText('RED (act now)');
  await expect(page.getByTestId('why-safe')).toContainText('below the road limit');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('why-sheet')).toHaveCount(0);
  await shot(page, 'v3-drive-phone-warning');

  // Desktop layout of the same moment.
  await page.setViewportSize({ width: 1440, height: 900 });
  const me = Number(await strip.getAttribute('data-chainage'));
  await publishOthers(page, me, lead, false);
  await page.waitForTimeout(900);
  await expect(page.getByTestId('drive-stop')).toBeInViewport();
  await shot(page, 'v3-drive-desktop');
  await page.setViewportSize({ width: 844, height: 390 });
  await publishOthers(page, me, lead, false);
  await page.waitForTimeout(900);
  await expect(page.getByTestId('drive-stop')).toBeInViewport();
  await shot(page, 'v3-drive-phone-landscape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('palette-toggle').click(); // auto -> night
  await expect(page.getByTestId('drive-root')).toHaveAttribute('data-palette', 'night');
  await publishOthers(page, Number(await strip.getAttribute('data-chainage')), lead, false);
  await page.waitForTimeout(900);
  await shot(page, 'v3-drive-phone-night');

  await page.getByTestId('drive-stop').click();
  await expect(page.getByTestId('drive-start')).toBeVisible();
  await expect(page.locator('[data-testid="map-vehicle"]')).toHaveCount(0);
});

test('one-tap Start journey: nearest road, Normal mode, green beacon and the 2-second rule', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const seen = await mockBackend(page);
  await page.goto('/drive?transport=loopback');
  await page.getByTestId('drive-start').click();
  // No sheet: road, mode and pre-flight are automatic.
  await expect(page.getByTestId('drive-stop')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByTestId('live-sheet')).toHaveCount(0);
  await expect(page.getByTestId('thresholds-badge')).toHaveCount(0);

  await drive(context, page, 5, 10);
  const strip = page.getByTestId('live-strip');
  await expect(strip).toHaveAttribute('data-matched', 'yes');
  await expect(strip).toHaveAttribute('data-road-nearby', 'yes');
  const beacon = page.getByTestId('beacon');
  await expect(beacon).toHaveAttribute('data-tone', 'GREEN');
  await expect(beacon).toContainText('SAFE');
  await expect(page.getByTestId('beacon-line')).toContainText('No stopped vehicles ahead');
  // Clear air (no fog data on this road): no safe-speed number at all, never "426".
  await expect(page.getByTestId('safe-speed-kmh')).toHaveCount(0);

  // Another Kohra Kavach vehicle about 2 s ahead and slower than me: under 2 s, the beacon turns amber/red.
  let tone = '';
  let cause = '';
  for (let i = 0; i < 10 && cause !== 'FOLLOW'; i++) {
    const me = Number(await strip.getAttribute('data-chainage'));
    await page.evaluate((chainageM) => {
      const lb = (window as unknown as { __kkLoopback: Loopback }).__kkLoopback;
      const band = Math.floor(chainageM / 2000);
      lb.publish(`kk/v1/tel/test-highway-b/sb/${band}`, {
        v: 1,
        type: 'tel',
        sid: 's-e2e-front-1',
        src: 'phone',
        corridor: 'test-highway-b',
        cw: 'sb',
        band,
        chainageM,
        lat: 25.57,
        lon: 85.126,
        speedMps: 7,
        accelMps2: 0,
        headingDeg: 195,
        matchConf: 0.9,
        fogMode: false,
        demo: false,
        tMs: Date.now(),
      });
    }, me + 30);
    const f = Math.min(1, ((5 + i) * 10) / 1370);
    await context.setGeolocation({
      latitude: A.lat + (B.lat - A.lat) * f,
      longitude: A.lon + (B.lon - A.lon) * f,
      accuracy: 5,
    });
    await page.waitForTimeout(1000);
    // One snapshot: the beacon updates four times a second.
    [tone, cause] = await beacon.evaluate((el) => [
      el.getAttribute('data-tone') ?? '',
      el.getAttribute('data-cause') ?? '',
    ]);
  }
  expect(cause).toBe('FOLLOW');
  expect(['AMBER', 'RED']).toContain(tone);
  await expect(page.getByTestId('beacon-line')).toContainText(/Keep 2 s gap|Too close/);
  await shot(page, 'v3-drive-phone-following');

  // A normal journey records nothing (no recording, no upload).
  await expect(page.getByTestId('chip-rec')).toHaveCount(0);
  await page.getByTestId('drive-stop').click();
  await expect(page.getByTestId('toast')).toContainText('Nothing was recorded');
  await expect(page.getByTestId('drive-start')).toContainText('Start journey');
  expect(seen.presigns).toHaveLength(0);
  expect(seen.uploads).toBe(0);
});

test('a lost connection during a journey shows "No connection — warnings paused", never green', async ({
  page,
  context,
}) => {
  // 19 Dec road test: the car's tablet lost its hotspot on every approach and still showed SAFE.
  test.setTimeout(60_000);
  await mockBackend(page);
  await page.goto('/drive?transport=loopback');
  await page.getByTestId('drive-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible({ timeout: 25_000 });
  await drive(context, page, 4, 10);
  const beacon = page.getByTestId('beacon');
  await expect(beacon).toHaveAttribute('data-tone', 'GREEN');

  await page.evaluate(() =>
    (window as unknown as { __kkLoopback: Loopback }).__kkLoopback.setOnline(false),
  );
  await expect(beacon).toHaveAttribute('data-cause', 'NO_LINK', { timeout: 5_000 });
  await expect(beacon).toHaveAttribute('data-tone', 'PAUSED');
  await expect(page.getByTestId('beacon-line')).toContainText('No connection — warnings paused');
  await expect(beacon).not.toContainText('SAFE');
  await expect(page.getByTestId('chip-network')).toHaveAttribute('data-state', 'bad');
  await shot(page, 'v3-drive-phone-offline');

  await page.evaluate(() =>
    (window as unknown as { __kkLoopback: Loopback }).__kkLoopback.setOnline(true),
  );
  await expect(beacon).toHaveAttribute('data-tone', 'GREEN', { timeout: 5_000 });
  await page.getByTestId('drive-stop').click();
});
