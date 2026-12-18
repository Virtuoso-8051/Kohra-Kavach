import { expect, test } from '@playwright/test';

test.use({
  permissions: ['geolocation', 'clipboard-read', 'clipboard-write'],
  geolocation: { latitude: 25.5941, longitude: 85.1376, accuracy: 8 },
});

test.describe('diagnostics', () => {
  test('renders the checks with a secure context', async ({ page }) => {
    await page.goto('/diag');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Check this phone');
    const results = page.getByTestId('diag-results');
    await expect(results.locator('[data-check="secure"]')).toHaveAttribute('data-state', 'ok');
    await expect(results.locator('[data-check="online"]')).toHaveAttribute('data-state', 'ok');
    await expect(results.locator('[data-check="gps-rate"]')).toContainText('Not tested');
  });

  test('the sensor test reads a GPS fix', async ({ page }) => {
    await page.goto('/diag');
    await page.getByTestId('diag-sensors-start').click();
    await expect(page.getByTestId('diag-sensors-stop')).toBeVisible();
    // The emulated position gives one fix: accuracy and speed availability are read from it.
    await expect(page.locator('[data-check="gps-rate"]')).toContainText('±8 m', {
      timeout: 15_000,
    });
    await expect(page.locator('[data-check="gps-rate"]')).toContainText('1 fix so far');
    await expect(page.locator('[data-check="gps-speed"]')).toBeVisible();
  });

  test('wake lock and vibration tests report a result', async ({ page }) => {
    await page.goto('/diag');
    await page.getByTestId('diag-vibrate').click();
    await expect(page.locator('[data-check="vibrate"]')).not.toContainText('Not tested');
    await page.getByTestId('diag-wake').click();
    await expect(page.locator('[data-check="wake"]')).not.toContainText('Not tested');
  });

  test('Copy results puts the report on the clipboard', async ({ page }) => {
    await page.goto('/diag');
    await page.getByTestId('diag-copy').click();
    await expect(page.getByTestId('diag-copy')).toContainText('Copied');
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toContain('Kohra Kavach diagnostics');
    expect(text).toContain('Secure context (HTTPS): Yes');
  });

  test('the MQTT test is available once the backend config is loaded', async ({ page }) => {
    await page.goto('/diag');
    const config = await page.request.get('/config.json');
    const configured = config.ok() && (config.headers()['content-type'] ?? '').includes('json');
    if (configured) await expect(page.getByTestId('diag-mqtt')).toBeEnabled();
    else await expect(page.getByTestId('diag-mqtt')).toBeDisabled();
  });

  // Needs network access to the deployed backend: E2E_LIVE=1 npm run e2e
  test('live: guest identity and 10-message round trip through AWS IoT Core', async ({ page }) => {
    test.skip(process.env.E2E_LIVE !== '1', 'set E2E_LIVE=1 to run against the deployed backend');
    await page.goto('/diag');
    await page.getByTestId('diag-mqtt').click();
    await expect(page.locator('[data-check="mqtt-id"]')).toBeVisible({ timeout: 40_000 });
    const rtt = page.locator('[data-check="mqtt-rtt"]');
    await expect(rtt).toContainText('median');
    await expect(rtt).not.toHaveAttribute('data-state', 'bad');
  });
});
