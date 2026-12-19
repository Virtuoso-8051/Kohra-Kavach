import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * The Drive beacon (one status circle) on every screen size, the pre-drive self-test and the
 * same-vehicle merge. Live loopback session (?transport=loopback) with a mocked GPS drive on Test
 * Highway B (southbound); other phones publish into the in-page broker (validated on delivery).
 * Review screenshots are written only when KK_SHOT_DIR is set (the same flows record the demo video).
 */
test.use({
  hasTouch: true,
  isMobile: true,
  permissions: ['geolocation'],
  geolocation: { latitude: 25.577627, longitude: 85.127336, accuracy: 5 },
});

const A = { lat: 25.577627, lon: 85.127336 };
const B = { lat: 25.565636, lon: 85.123836 };
const LEN_M = 1370;
const SHOT_DIR = process.env.KK_SHOT_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) return;
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) });
}

async function mockBackend(page: Page): Promise<void> {
  await page.route('**/v1/time', (route) =>
    route.fulfill({
      json: { serverMs: Date.now() },
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
}

type Loopback = {
  publish: (topic: string, payload: unknown, retain?: boolean) => void;
  setOnline: (on: boolean) => void;
};

/** Mocked drive: position i seconds into the trip at `mps`. */
async function moveTo(context: BrowserContext, i: number, mps: number): Promise<void> {
  const f = Math.min(1, (i * mps) / LEN_M);
  await context.setGeolocation({
    latitude: A.lat + (B.lat - A.lat) * f,
    longitude: A.lon + (B.lon - A.lon) * f,
    accuracy: 5,
  });
}

/**
 * Keep driving (one fix a second, as a phone does) until the beacon shows `attr` = `value`;
 * returns the new trip second.
 */
async function driveUntil(
  page: Page,
  context: BrowserContext,
  i: number,
  attr: string,
  value: string,
  each?: () => Promise<void>,
): Promise<number> {
  const beacon = page.getByTestId('beacon');
  for (let k = 0; k < 8; k++) {
    if ((await beacon.getAttribute(attr)) === value) return i;
    await moveTo(context, ++i, 10);
    await each?.();
    await page.waitForTimeout(1000);
  }
  await expect(beacon).toHaveAttribute(attr, value);
  return i;
}

async function myChainage(page: Page): Promise<number> {
  return Number(await page.getByTestId('live-strip').getAttribute('data-chainage'));
}

/** A STOPPED / HARD_BRAKE report from another phone at `chainageM`. */
async function report(
  page: Page,
  sid: string,
  n: number,
  chainageM: number,
  kind: 'STOPPED' | 'HARD_BRAKE' = 'STOPPED',
): Promise<void> {
  await page.evaluate(
    ({ sid, n, chainageM, kind }) => {
      const lb = (window as unknown as { __kkLoopback: Loopback }).__kkLoopback;
      const band = Math.floor(chainageM / 2000);
      lb.publish(`kk/v1/rep/test-highway-b/sb/${band}`, {
        v: 1,
        type: 'rep',
        eventId: `7e1c0000-0000-4000-8000-0000000b${String(n).padStart(4, '0')}`,
        sid,
        src: 'phone',
        kind,
        corridor: 'test-highway-b',
        cw: 'sb',
        band,
        chainageM,
        lat: 25.57,
        lon: 85.126,
        speedBeforeMps: 8,
        peakDecelMps2: kind === 'HARD_BRAKE' ? 6 : 3,
        matchConf: 0.95,
        eventConf: 0.9,
        fogMode: false,
        demo: true,
        tDetectMs: Date.now(),
        seq: n,
      });
    },
    { sid, n, chainageM, kind },
  );
}

async function startJourney(page: Page, context: BrowserContext): Promise<number> {
  await mockBackend(page);
  await page.addInitScript(() => localStorage.setItem('kk.drive.paletteMode', 'day'));
  await page.goto('/drive?transport=loopback');
  await page.getByTestId('drive-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible({ timeout: 25_000 });
  let i = 0;
  for (; i < 4; i++) {
    await moveTo(context, i + 1, 10);
    await page.waitForTimeout(1000);
  }
  await expect(page.getByTestId('live-strip')).toHaveAttribute('data-matched', 'yes');
  return i;
}

/** No overlapping or cut text: every element inside the viewport and the panel, nothing clipped. */
async function expectCleanLayout(page: Page): Promise<void> {
  const issues = await page.evaluate(() => {
    const out: string[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const box = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
    const panel = box('[data-testid="drive-strip"]');
    const top = box('.kk-top');
    if (!panel) return ['no panel'];
    if (panel.left < 0 || panel.right > vw + 0.5 || panel.bottom > vh + 0.5 || panel.top < 0)
      out.push(`panel outside the viewport ${JSON.stringify(panel)}`);
    // The top overlay (controls, road pill) never runs into the panel.
    if (top) {
      const inter =
        Math.min(top.right, panel.right) - Math.max(top.left, panel.left) > 0 &&
        Math.min(top.bottom, panel.bottom) - Math.max(top.top, panel.top) > 0;
      // The top column can be taller than its content: compare its last visible child.
      const last = [...document.querySelectorAll('.kk-top > *')]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.height > 0);
      const contentBottom = Math.max(...last.map((r) => r.bottom));
      const lastRight = Math.max(...last.map((r) => r.right));
      if (inter && contentBottom > panel.top && lastRight > panel.left)
        out.push(`top overlay overlaps the panel (${contentBottom} > ${panel.top})`);
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      '[data-testid="drive-strip"] *:not(svg):not(svg *)',
    )) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible')
        out.push(`clipped text: ${el.textContent?.slice(0, 40)}`);
      if (r.right > vw + 0.5 || r.left < -0.5)
        out.push(`off screen: ${el.textContent?.slice(0, 40)}`);
    }
    // The three parts of the beacon row never overlap each other.
    const row = [
      box('.kk-panel-speed'),
      box('[data-testid="beacon"]'),
      box('[data-testid="drive-stop"]'),
    ];
    for (let i = 0; i < row.length - 1; i++) {
      const a = row[i];
      const b = row[i + 1];
      if (a && b && a.right > b.left + 0.5) out.push(`row parts overlap (${i})`);
    }
    const line = document.querySelector<HTMLElement>('.kk-beacon-line');
    if (line && line.scrollWidth > line.clientWidth + 1) out.push('beacon line cut');
    return out;
  });
  expect(issues).toEqual([]);
}

const SIZES = [
  { name: 'phone-360x640', width: 360, height: 640 },
  { name: 'phone-412x915', width: 412, height: 915 },
  { name: 'tablet-800x1280', width: 800, height: 1280 },
  { name: 'landscape-915x412', width: 915, height: 412 },
  { name: 'landscape-740x360', width: 740, height: 360 },
] as const;

for (const size of SIZES) {
  test(`beacon green / amber / red at ${size.name}: one circle, one line, nothing cut or overlapping`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    let i = await startJourney(page, context);
    const beacon = page.getByTestId('beacon');

    // GREEN: nothing ahead.
    await expect(beacon).toHaveAttribute('data-tone', 'GREEN');
    await expect(page.getByTestId('beacon-line')).toHaveText('No stopped vehicles ahead');
    await expect(page.getByTestId('safe-speed-kmh')).toHaveCount(0);
    await expectCleanLayout(page);
    await shot(page, `beacon-green-${size.name}`);

    // AMBER: a stopped vehicle reported 1.6 km ahead (beyond the 45 s braking budget at 36 km/h).
    const me = await myChainage(page);
    await report(page, 's-far-stop-01', 1, me + 1600);
    i = await driveUntil(page, context, i, 'data-tone', 'AMBER');
    await expect(beacon).toHaveAttribute('data-level', 'ADVISORY');
    await expect(page.getByTestId('beacon-line')).toHaveText('Stopped vehicle ahead');
    await expect(page.getByTestId('beacon-distance')).toHaveText(/^1\.[56]$/);
    await expect(beacon).toContainText('km');
    await expectCleanLayout(page);
    await shot(page, `beacon-amber-${size.name}`);

    // RED: inside the braking budget (300 m at 10 m/s: t* = 30 s <= 45 s).
    await report(page, 's-near-stop-1', 2, (await myChainage(page)) + 300);
    i = await driveUntil(page, context, i, 'data-tone', 'RED');
    await expect(beacon).toHaveAttribute('data-pulse', 'slow');
    await expect(page.getByTestId('beacon-line')).toContainText(/Slow down|Slow to/);
    const d = Number(await beacon.getAttribute('data-distance'));
    expect(d).toBeGreaterThan(200);
    expect(d).toBeLessThan(320);
    await expectCleanLayout(page);
    await shot(page, `beacon-red-${size.name}`);

    // RED fast: "Brake now" within the emergency stopping distance + margin.
    await report(page, 's-brake-stop1', 3, (await myChainage(page)) + 60);
    i = await driveUntil(page, context, i, 'data-level', 'CRITICAL');
    await expect(beacon).toHaveAttribute('data-pulse', 'fast');
    await expect(page.getByTestId('beacon-line')).toContainText('Brake now');
    await expectCleanLayout(page);
    await shot(page, `beacon-critical-${size.name}`);

    if (size.name === 'phone-360x640') {
      // Hindi on the smallest phone: still one circle, nothing cut or overlapping.
      await page.getByTestId('lang-hi').click();
      await expect(page.getByTestId('beacon-line')).toContainText('ब्रेक');
      await expectCleanLayout(page);
      await shot(page, `beacon-critical-hindi-${size.name}`);
    }
    if (size.name === 'phone-412x915') {
      // Night palette: same beacon, readable on the dark map.
      await page.getByTestId('palette-toggle').click(); // day -> auto
      await page.getByTestId('palette-toggle').click(); // auto -> night
      await expect(page.getByTestId('drive-root')).toHaveAttribute('data-palette', 'night');
      await page.waitForTimeout(500);
      await shot(page, `beacon-critical-night-${size.name}`);
      // Offline: grey, never green, with the reason.
      await page.evaluate(() =>
        (window as unknown as { __kkLoopback: Loopback }).__kkLoopback.setOnline(false),
      );
      await expect(beacon).toHaveAttribute('data-badge', 'NO_LINK', { timeout: 5_000 });
      await shot(page, `beacon-critical-offline-${size.name}`);
    }
    await page.getByTestId('drive-stop').click();
    await expect(page.getByTestId('drive-start')).toBeVisible();
  });
}

test('a second phone in my own vehicle is merged: "1 with you", no "Vehicle ahead", and its reports never alarm', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 412, height: 915 });
  let i = await startJourney(page, context);
  const beacon = page.getByTestId('beacon');
  // The tablet's phone rides along 4 m ahead at my speed (field: "Vehicle ahead · 5 m"): it
  // reports every 0.5 s from inside the page, so a slow test machine cannot make it look stale.
  await page.evaluate(() => {
    const lb = (window as unknown as { __kkLoopback: Loopback }).__kkLoopback;
    const w = window as unknown as { __kkSameCar?: number };
    w.__kkSameCar = window.setInterval(() => {
      const strip = document.querySelector<HTMLElement>('[data-testid="live-strip"]');
      const chainageM = Number(strip?.dataset.chainage ?? 0) + 4;
      const band = Math.floor(chainageM / 2000);
      lb.publish(`kk/v1/tel/test-highway-b/sb/${band}`, {
        v: 1,
        type: 'tel',
        sid: 's-same-car-01',
        src: 'phone',
        corridor: 'test-highway-b',
        cw: 'sb',
        band,
        chainageM,
        lat: 25.57,
        lon: 85.126,
        speedMps: 10,
        accelMps2: 0,
        headingDeg: 195,
        matchConf: 0.9,
        fogMode: false,
        demo: true,
        tMs: Date.now(),
      });
    }, 500);
  });
  for (let k = 0; k < 8; k++) {
    await moveTo(context, ++i, 10);
    await page.waitForTimeout(1000);
  }
  await expect(page.getByTestId('chip-with-you')).toHaveText('1 with you');
  await expect(page.locator('[data-testid="map-vehicle"][data-sid="s-same-car-01"]')).toHaveCount(
    0,
  );
  await expect(page.getByTestId('drive-map')).not.toContainText('Vehicle ahead');
  // It reports a hard brake 20 m "ahead" (GPS error): my own vehicle, so no alarm.
  await report(page, 's-same-car-01', 9, (await myChainage(page)) + 20, 'HARD_BRAKE');
  for (let k = 0; k < 3; k++) {
    await moveTo(context, ++i, 10);
    await page.waitForTimeout(1000);
    await expect(beacon).not.toHaveAttribute('data-tone', /RED|AMBER/);
  }
  await shot(page, 'beacon-with-you-phone-412x915');
  await page.getByTestId('drive-stop').click();
});

test('Check before you drive: seven plain-language rows, done in five seconds, then Start', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await mockBackend(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/drive?transport=loopback');
  await page.getByTestId('drive-check-open').click();
  const list = page.getByTestId('drive-check-list');
  await expect(list.locator('li')).toHaveCount(7);
  await expect(list.locator('[data-check="gps"]')).toHaveAttribute('data-state', 'ok', {
    timeout: 6_000,
  });
  await expect(list.locator('[data-check="server"]')).toHaveAttribute('data-state', 'info');
  await expect(list.locator('[data-check="road"]')).toHaveAttribute('data-state', /ok|warn/);
  // After five seconds nothing is left pending.
  await page.waitForTimeout(5_500);
  await expect(list.locator('[data-state="pending"]')).toHaveCount(0);
  await expect(page.getByTestId('drive-check-summary')).not.toHaveAttribute(
    'data-summary',
    'running',
  );
  await expect(list).toContainText('Battery saver');
  await shot(page, 'drive-check-phone');
  await page.getByTestId('drive-check-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible({ timeout: 25_000 });
  await page.getByTestId('drive-stop').click();
});
