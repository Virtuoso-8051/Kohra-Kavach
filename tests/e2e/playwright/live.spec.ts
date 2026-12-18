import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * Live Drive mode with a mocked GPS drive on the City–Town road (southbound), using the in-page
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
  await page.goto('/drive?transport=loopback');
  await page.getByTestId('source-live').click();
  await page.getByTestId('drive-start').click();

  const sheet = page.getByTestId('live-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[data-check="gps"]')).toHaveAttribute('data-state', 'ok');
  await expect(sheet.locator('[data-check="clock"]')).toHaveAttribute('data-state', 'ok');
  await expect(sheet.locator('[data-check="recorder"]')).toHaveAttribute('data-state', /ok|warn/);
  await expect(page.getByTestId('corridor-test-highway-b')).toBeAttached();
  await page.getByTestId('mode-FIELD').locator('..').click();
  await page.getByTestId('role-LEAD').locator('..').click();
  await expect(page.getByTestId('role-LEAD')).toBeChecked();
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
  expect(file.suggestedFilename()).toMatch(/^kohra-kavach-.+-lead-.+\.ndjson$/);
  const lines = readFileSync((await file.path())!, 'utf8')
    .trimEnd()
    .split('\n')
    .map((l) => JSON.parse(l) as { type: string; dir?: string; topic?: string });
  expect(lines[0]!.type).toBe('header');
  const types = new Set(lines.map((l) => l.type));
  for (const t of ['gps', 'clock', 'sync', 'note']) expect(types.has(t)).toBe(true);
  expect(
    lines.some(
      (l) => l.type === 'mqtt' && l.dir === 'OUT' && l.topic?.startsWith('kk/v1/tel/test-highway-b/'),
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
