import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const shotDir = process.env.KK_SHOT_DIR;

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

  test('one 3D simulation: six story steps follow the scroll and can be selected', async ({
    page,
  }) => {
    await page.goto('/#story');
    await expect(page.getByTestId('how-step-1')).toHaveAttribute('aria-pressed', 'true');
    // The hero and the story are the same scene: exactly one 3D canvas on the page.
    await expect(page.getByRole('img', { name: /3D simulation: cars cruise in fog/ })).toHaveCount(
      1,
    );
    await expect(page.getByTestId('story')).toBeVisible();
    await page.getByTestId('how-step-3').click();
    await expect(page.getByTestId('how-step-3')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 15_000,
    });
    await expect(page.getByText('A queue forms')).toBeVisible();
    await page.getByTestId('how-step-4').click();
    await expect(page.getByText('The phone pulses to AWS IoT Core')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByTestId('how-step-6').click();
    await expect(page.getByTestId('how-step-6')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 15_000,
    });
    await expect(page.getByText('Followers stop with room to spare')).toBeVisible();
  });

  test('the vehicle models load and the scene renders without errors', async ({ page }) => {
    const bad: string[] = [];
    page.on('pageerror', (e) => bad.push(e.message));
    page.on('response', (r) => {
      if (r.url().includes('/models/') && !r.ok()) bad.push(`${r.status()} ${r.url()}`);
    });
    const models = page.waitForResponse((r) => r.url().endsWith('/models/sedan.glb'));
    await page.goto('/');
    expect((await models).ok()).toBe(true);
    await page.waitForTimeout(1500);
    expect(bad).toEqual([]);
  });

  test('reduced motion: no pinned scroll, steps still switch the frozen scene', async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto('/#story');
    await expect(page.getByTestId('how-step-1')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('how-step-5').click();
    await expect(page.getByTestId('how-step-5')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('A warning wave runs back')).toBeVisible();
    const h = await page.getByTestId('story').evaluate((el) => el.getBoundingClientRect().height);
    expect(h).toBeLessThan(1200);
    await context.close();
  });

  test('without WebGL the steps and the safe-speed slider still work', async ({ browser }) => {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
        if (/webgl/.test(kind)) return null;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return (orig as any).apply(this, arguments);
      } as typeof orig;
    });
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByText(/3D simulation needs WebGL/)).toBeVisible();
    await page.getByTestId('how-step-4').click();
    await expect(page.getByTestId('how-step-4')).toHaveAttribute('aria-pressed', 'true', {
      timeout: 15_000,
    });
    await page.getByTestId('hero-visibility').fill('50');
    await expect(page.getByTestId('hero-safe-speed')).toHaveText('54');
    await context.close();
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

  test('footer credits the CC0 vehicle models', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('footer-credits')).toContainText('Kenney');
    await expect(page.getByTestId('footer-credits')).toContainText('CC0');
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

  test('3D valley background rides the scroll, keeps text readable and has chips', async ({
    page,
  }) => {
    await page.goto('/');
    const canvas = page.getByTestId('valley-bg').locator('canvas');
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
    await expect(page.getByTestId('valley-bg')).toHaveAttribute('data-lite', 'false');
    const u0 = Number(await canvas.getAttribute('data-u'));
    await expect(page.getByTestId('preloader'))
      .toHaveCount(0, { timeout: 20_000 })
      .catch(() => {});
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true });
      await page.waitForTimeout(6000);
      await page.screenshot({ path: join(shotDir, 'v4-landing-hero.png') });
    }
    const h = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    await page.evaluate((y) => window.scrollTo(0, y), h * 0.62);
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-u')), { timeout: 10_000 })
      .toBeGreaterThan(u0 + 0.2);
    await expect(page.getByTestId('valley-chip').first()).toBeAttached();
    if (shotDir) {
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(shotDir, 'v4-landing-mid-scroll.png') });
    }
    // Exactly one story canvas besides the background one.
    await expect(page.getByRole('img', { name: /3D simulation: cars cruise in fog/ })).toHaveCount(
      1,
    );
  });

  test('3D valley: reduced motion draws a still frame; phones get the light version', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const canvas = page.getByTestId('valley-bg').locator('canvas');
    await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 20_000 });
    await expect(page.getByTestId('valley-bg')).toHaveAttribute('data-still', 'true');
    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForTimeout(600);
    expect(Number(await canvas.getAttribute('data-u'))).toBeLessThan(0.2);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('valley-bg')).toHaveAttribute('data-lite', 'true');
  });
});
