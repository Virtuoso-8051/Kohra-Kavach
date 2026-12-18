import { expect, test } from '@playwright/test';

test.describe('safe speed slider', () => {
  test('visibility drives the safe speed with the core physics', async ({ page }) => {
    await page.goto('/#safe-speed');
    const slider = page.getByTestId('visibility-slider');
    const value = page.getByTestId('safe-speed-value');
    await slider.scrollIntoViewIfNeeded();

    await slider.fill('50');
    await expect(value).toHaveText('54'); // plan 6.3: V = 50 m -> 54 km/h
    await slider.fill('30');
    await expect(value).toHaveText('38'); // V = 30 m -> 38 km/h
    await slider.fill('300');
    await expect(value).toHaveText('156');
  });

  test('the 75 km/h fog limit is flagged when you cannot stop within what you see', async ({
    page,
  }) => {
    await page.goto('/#safe-speed');
    const slider = page.getByTestId('visibility-slider');
    const verdict = page.getByTestId('limit-verdict');
    await slider.fill('50');
    await expect(verdict).toHaveAttribute('data-over', 'true');
    await expect(verdict).toContainText('still be doing');
    await slider.fill('300');
    await expect(verdict).toHaveAttribute('data-over', 'false');
    await expect(verdict).toContainText('to spare');
  });

  test('works with the keyboard', async ({ page }) => {
    await page.goto('/#safe-speed');
    const slider = page.getByTestId('visibility-slider');
    await slider.focus();
    await slider.press('Home');
    await expect(page.getByTestId('fog-category')).toContainText('Very dense fog');
    await slider.press('End');
    await expect(page.getByTestId('fog-category')).toContainText('Moderate fog');
  });

  test('is computed offline', async ({ page, context }) => {
    await page.goto('/#safe-speed');
    await context.setOffline(true);
    await page.getByTestId('visibility-slider').fill('100');
    await expect(page.getByTestId('safe-speed-value')).toHaveText('82');
    await context.setOffline(false);
  });
});
