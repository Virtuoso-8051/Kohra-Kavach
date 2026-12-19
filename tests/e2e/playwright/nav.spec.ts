import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Drive navigation ("Where to?"): destination search and car route from Amazon Location (mocked at
 * the network layer), the route on the map, the next-turn banner, Kohra Kavach protection where the
 * route runs on a mapped road, "not on this road" elsewhere, and a reroute after leaving the route.
 * Uses the in-page loopback broker (?transport=loopback), so no AWS connection is needed.
 */
test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  permissions: ['geolocation'],
  geolocation: { latitude: 25.577627, longitude: 85.127336, accuracy: 5 },
});

// A -> B: City–Town southbound carriageway (mapped); B -> C: east, off every mapped road.
const A = { lat: 25.577627, lon: 85.127336 };
const B = { lat: 25.565636, lon: 85.123836 };
const C = { lat: 25.565636, lon: 85.13 };

const ROUTE = {
  LegGeometryFormat: 'Simple',
  Routes: [
    {
      Summary: { Distance: 2000, Duration: 240 },
      MajorRoadLabels: [{ RouteNumber: { Language: 'en', Value: 'Highway A' } }],
      Legs: [
        {
          Geometry: {
            LineString: [
              [A.lon, A.lat],
              [B.lon, B.lat],
              [C.lon, C.lat],
            ],
          },
          VehicleLegDetails: {
            TravelSteps: [
              {
                Type: 'Depart',
                Distance: 1370,
                Duration: 160,
                GeometryOffset: 0,
                Instruction: 'Head south on Highway A. Go for 1.4 km.',
              },
              {
                Type: 'Turn',
                Distance: 620,
                Duration: 80,
                GeometryOffset: 1,
                Instruction: 'Turn left onto Locality Road. Go for 620 m.',
                TurnStepDetails: { SteeringDirection: 'Left', TurnIntensity: 'Typical' },
              },
              {
                Type: 'Arrive',
                Distance: 0,
                Duration: 0,
                GeometryOffset: 2,
                Instruction: 'Arrive at your destination.',
              },
            ],
          },
        },
      ],
    },
  ],
};

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

async function mockAws(page: Page): Promise<{ suggest: number; routes: number }> {
  const seen = { suggest: 0, routes: 0 };
  await page.route('**/v1/time', (route) =>
    route.fulfill({ json: { serverMs: Date.now() }, headers: CORS }),
  );
  await page.route('https://places.geo.*.amazonaws.com/**', (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: CORS });
    seen.suggest++;
    return route.fulfill({
      headers: CORS,
      json: {
        ResultItems: [
          {
            Title: 'Locality Chowk, City, State, India',
            SuggestResultItemType: 'Place',
            Place: {
              PlaceId: 'e2e-place-1',
              Address: { Label: 'Locality Chowk, City, State, India' },
              Position: [C.lon, C.lat],
            },
          },
        ],
      },
    });
  });
  await page.route('https://routes.geo.*.amazonaws.com/**', (route) => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: CORS });
    seen.routes++;
    return route.fulfill({ headers: CORS, json: ROUTE });
  });
  return seen;
}

async function moveAlong(
  context: BrowserContext,
  page: Page,
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  seconds: number,
) {
  for (let i = 1; i <= seconds; i++) {
    const f = i / seconds;
    await context.setGeolocation({
      latitude: from.lat + (to.lat - from.lat) * f,
      longitude: from.lon + (to.lon - from.lon) * f,
      accuracy: 5,
    });
    await page.waitForTimeout(1000);
  }
}

async function shot(page: Page, name: string) {
  if (!process.env.KK_SHOT_DIR) return;
  mkdirSync(process.env.KK_SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(process.env.KK_SHOT_DIR, `${name}.png`) });
}

test('Where to: search, route on the map, next turn, Kavach on/off the mapped road, reroute', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const seen = await mockAws(page);
  await page.goto('/drive?transport=loopback');

  // Search a destination (biased to my position) and pick it.
  const input = page.getByTestId('where-to-input');
  await input.click();
  await input.fill('Locality');
  const option = page.getByTestId('where-to-option').first();
  await expect(option).toContainText('Locality Chowk');
  await option.click();

  // Route summary: distance, time and the major road; route and destination on the map.
  const summary = page.getByTestId('nav-summary');
  await expect(summary).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('nav-dest')).toHaveText('Locality Chowk');
  await expect(page.getByTestId('nav-eta')).toContainText('2.0 km · 4 min · Highway A');
  await expect(page.getByTestId('map-destination')).toBeAttached();
  expect(seen.routes).toBe(1);
  await shot(page, 'v3-drive-nav-route');

  // With a route chosen the idle card shrinks to one bar so the route stays visible; details on demand.
  const card = page.getByTestId('hazard-card');
  await expect(card).toHaveAttribute('data-compact', 'true');
  expect((await card.boundingBox())!.height).toBeLessThan(70);
  await shot(page, 'v4-drive-route');
  await page.getByTestId('idle-toggle').click();
  await expect(card).toHaveAttribute('data-compact', 'open');
  await expect(page.getByTestId('road-chip')).toBeVisible();
  await shot(page, 'v4-drive-route-open');

  // Start: the road stays Automatic; navigation and Kohra Kavach run together.
  await expect(page.getByTestId('road-chip')).toHaveAttribute('data-choice', 'auto');
  await page.getByTestId('drive-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible({ timeout: 25_000 });
  const next = page.getByTestId('nav-next');
  await expect(next).toHaveAttribute('data-kind', 'left');
  await expect(next).toContainText('Turn left onto Locality Road.');

  await moveAlong(context, page, A, B, 6);
  await expect(page.getByTestId('live-strip')).toHaveAttribute('data-matched', 'yes');
  await expect(page.getByTestId('kavach-on')).toBeVisible();
  await expect(page.getByTestId('off-kavach')).toHaveCount(0);
  await shot(page, 'v3-drive-nav-kavach');

  // Leave the mapped road along the route: alerts pause, navigation continues.
  await moveAlong(context, page, B, { lat: C.lat, lon: C.lon - 0.0005 }, 4);
  const off = page.getByTestId('off-kavach');
  await expect(off).toBeVisible({ timeout: 12_000 });
  await expect(off).toContainText('Kavach protection not on this road');
  await expect(off).toContainText('navigation continues');
  await expect(next).toBeVisible();

  // More than 50 m off the route for 10 s: a new route is requested.
  for (let i = 0; i < 14 && seen.routes < 2; i++) {
    await context.setGeolocation({
      latitude: C.lat + 0.0025 + i * 0.00001,
      longitude: C.lon - 0.001,
      accuracy: 5,
    });
    await page.waitForTimeout(1000);
  }
  expect(seen.routes).toBeGreaterThanOrEqual(2);

  await page.getByTestId('drive-stop').click();
  await expect(page.getByTestId('toast')).toContainText('Nothing was recorded');
  // The destination stays for the next start; clear it.
  await page.getByTestId('nav-clear').click();
  await expect(page.getByTestId('where-to-input')).toBeVisible();
  await expect(page.getByTestId('map-destination')).toHaveCount(0);
  await expect(card).not.toHaveAttribute('data-compact', /.+/);
});

test('test mode is visible with ?dev=1 on the idle screen and in the top bar during a session', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await mockAws(page);
  await page.goto('/drive?transport=loopback&dev=1');
  await page.getByTestId('drive-test-mode').click();
  const sheet = page.getByTestId('live-sheet');
  await expect(sheet).toContainText('records this journey');
  await page.getByTestId('mode-WALKING').locator('..').click();
  await expect(page.getByTestId('live-start')).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId('live-start').click();
  await expect(page.getByTestId('drive-stop')).toBeVisible();
  await expect(page.getByTestId('chip-rec')).toBeVisible();
  await expect(page.getByTestId('thresholds-badge')).toContainText(/Walking/i);

  // Top bar during the session: reopen the sheet and restart with other settings.
  await page.getByTestId('test-mode-top').click();
  await expect(page.getByTestId('live-start')).toContainText('Restart with these settings');
  await page.getByTestId('mode-FIELD').locator('..').click();
  await page.getByTestId('live-start').click();
  await expect(sheet).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('thresholds-badge')).toContainText('Demo thresholds');
  await page.getByTestId('drive-stop').click();
  await expect(page.getByTestId('toast')).toContainText('Saved');
});
