import { expect, test } from '@playwright/test';

test.describe('landing page', () => {
  test('shows the headline, the 3D scene and a single Try Drive mode button', async ({ page }) => {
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
    await expect(page.getByTestId('header-cta')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Try Drive mode' })).toHaveCount(1);
    await expect(page.getByTestId('cta-story')).toBeVisible();
    await expect(page.getByTestId('hero-scene')).toBeVisible();
    // Preloader is gone once the page is ready.
    await expect(page.getByRole('progressbar', { name: 'Loading Kohra Kavach' })).toHaveCount(0);
  });

  test('"Try Drive mode" opens Drive mode', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('header-cta').click();
    await expect(page).toHaveURL(/\/drive$/);
    await expect(page.getByTestId('drive-start')).toBeVisible();
  });

  test('the header links to the Fog Lab and Control Room, and has no Replay', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Replay' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Diagnostics' })).toHaveCount(0);
    await nav.getByRole('link', { name: 'Fog Lab' }).click();
    await expect(page).toHaveURL(/\/lab$/);
    await page.goBack();
    await expect(page.getByTestId('footer-github')).toBeVisible();
    await expect(
      page.getByRole('contentinfo').getByRole('link', { name: 'Diagnostics' }),
    ).toBeVisible();
  });

  test('the hero fog slider updates the safe speed', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('hero-visibility').fill('50');
    await expect(page.getByTestId('hero-safe-speed')).toHaveText('54');
    await page.getByTestId('hero-visibility').fill('300');
    await expect(page.getByTestId('hero-safe-speed')).toHaveText('156');
  });

  test('the problem section shows the sourced numbers', async ({ page }) => {
    await page.goto('/#problem');
    const section = page.locator('#problem');
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByText('MoRTH, Road Accidents in India 2022')).toBeVisible();
    await expect(section.getByLabel('14,583')).toBeVisible();
    await expect(section.getByText('Draft AIS-230', { exact: true })).toBeVisible();
  });

  test('how it works: the four story steps follow the scroll and can be selected', async ({
    page,
  }) => {
    await page.goto('/#story');
    await expect(page.getByTestId('how-step-1')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('how-step-3').click();
    await expect(page.getByTestId('how-step-3')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 15_000,
    });
    await expect(page.getByRole('img', { name: /Scroll-driven 3D story/ })).toBeVisible();
    await page.getByTestId('how-step-4').click();
    await expect(page.getByTestId('how-step-4')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 15_000,
    });
  });

  test('the architecture diagram explains a service on hover', async ({ page }) => {
    await page.goto('/#aws');
    await page.getByTestId('node-lambda').hover();
    await expect(page.getByTestId('aws-detail')).toContainText('Fusion');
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
    await expect(page.getByTestId('cta-story')).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
