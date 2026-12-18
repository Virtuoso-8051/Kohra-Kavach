import { expect, test } from '@playwright/test';

test.describe('landing page', () => {
  test('shows the headline, the demo badge and both calls to action', async ({ page }) => {
    await page.goto('/');
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: /Invisible brake lights for India's fog highways/,
      }),
    ).toBeVisible();
    // Real status only: with no live vehicles there is no fake count, just the Control Room link.
    await expect(page.getByTestId('hero-status')).not.toContainText('vehicles live');
    await expect(page.getByTestId('hero-status')).not.toContainText('Yamuna');
    await expect(page.getByTestId('hero-control-link')).toHaveText('Control Room →');
    await expect(page.getByTestId('cta-drive')).toBeVisible();
    await expect(page.getByTestId('cta-lab')).toBeVisible();
    // Preloader is gone once the page is ready.
    await expect(page.getByRole('progressbar', { name: 'Loading Kohra Kavach' })).toHaveCount(0);
  });

  test('"Try Drive mode" opens Drive mode', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('cta-drive').click();
    await expect(page).toHaveURL(/\/drive$/);
    await expect(page.getByTestId('drive-start')).toBeVisible();
  });

  test('"Watch the Fog Lab" opens the lab page', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('cta-lab').click();
    await expect(page).toHaveURL(/\/lab$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('same fog');
  });

  test('the problem section shows the sourced numbers', async ({ page }) => {
    await page.goto('/#problem');
    const section = page.locator('#problem');
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByText('MoRTH, Road Accidents in India 2022')).toBeVisible();
    await expect(section.getByLabel('14,583')).toBeVisible();
    await expect(section.getByText('Draft AIS-230', { exact: true })).toBeVisible();
  });

  test('how it works: the three steps can be selected', async ({ page }) => {
    await page.goto('/#how');
    const step2 = page.getByTestId('how-step-2');
    await step2.click();
    await expect(step2).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('how-step-3').click();
    await expect(page.getByRole('img', { name: /Step 3 of 3: Warn/ })).toBeVisible();
  });

  test('Built on AWS: hovering a service explains its job', async ({ page }) => {
    await page.goto('/#aws');
    await page.getByTestId('aws-polly').hover();
    await expect(page.getByTestId('aws-detail')).toContainText('Hindi and English voice clips');
    await page.getByTestId('aws-sfn').focus();
    await expect(page.getByTestId('aws-detail')).toContainText('Monte Carlo');
  });

  test('footer links to the GitHub repository', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('footer-github')).toHaveAttribute(
      'href',
      'https://github.com/Virtuoso-8051/Kohra-Kavach',
    );
  });

  test('unknown routes show the 404 page with a way back', async ({ page }) => {
    await page.goto('/nowhere');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Lost in the fog');
    await page.getByRole('link', { name: 'Back to the start' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('has no horizontal scroll on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByTestId('cta-drive')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
