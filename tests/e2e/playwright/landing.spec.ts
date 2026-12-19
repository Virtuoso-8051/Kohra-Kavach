import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const shotDir = process.env.KK_SHOT_DIR;

/** The film sits below the problem section and only mounts near the viewport: bring it in, then wait. */
async function filmReady(page: Page): Promise<void> {
  await page.getByTestId('film-stage').scrollIntoViewIfNeeded();
  await expect(page.getByTestId('film')).toHaveAttribute('data-ready', 'true', {
    timeout: 90_000,
  });
}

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

  test('page order: the problem first, then the film, then AWS and the limits; no safe-speed section', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('#limits')).toBeAttached();
    const order = await page.evaluate(() =>
      [...document.querySelectorAll('main#main section[id]')].map((el) => el.id),
    );
    const at = (id: string) => order.indexOf(id);
    expect(at('problem')).toBeGreaterThanOrEqual(0);
    expect(at('problem')).toBeLessThan(at('story'));
    expect(at('story')).toBeLessThan(at('aws'));
    expect(at('aws')).toBeLessThan(at('limits'));
    expect(order).not.toContain('safe-speed');
    await expect(page.locator('#story')).toContainText('How it works');
    await expect(page.locator('#story').getByTestId('film')).toBeAttached();
    // The floating value chips that drifted over headings are gone.
    await expect(page.getByTestId('valley-chip')).toHaveCount(0);
  });

  test('the problem section shows the sourced numbers', async ({ page }) => {
    await page.goto('/#problem');
    const section = page.locator('#problem');
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByText('MoRTH, Road Accidents in India 2022')).toBeVisible();
    await expect(section.getByLabel('14,583')).toBeVisible();
    await expect(section.getByText('Draft AIS-230', { exact: true })).toBeVisible();
  });

  test('explainer film: one 3D film on the home page, subtitles, mechanism labels, result', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    const film = page.getByTestId('film');
    await filmReady(page);
    // The one simulation on the page: a single film canvas, labelled for screen readers.
    await expect(page.getByRole('img', { name: /Simulated 3D film/ })).toHaveCount(1);
    await expect(page.getByTestId('film-stage')).toContainText('Simulated');
    // It starts by itself once the whole frame is on screen, with the first subtitle.
    await page.getByTestId('film-stage').scrollIntoViewIfNeeded();
    await expect(film).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
    // With sound the film keeps real time whatever the frame rate, so the checks below pause it
    // and step through the story by seeking.
    await page.getByTestId('film-toggle').click();
    await expect(film).toHaveAttribute('data-status', 'paused');
    const seek = (t: number) =>
      page.evaluate(
        (x) => (window as unknown as { __kkFilm: { seek(t: number): void } }).__kkFilm.seek(x),
        t,
      );
    await seek(2);
    await expect(page.getByTestId('film-caption')).toHaveAttribute('data-caption', 'fog');
    await expect(page.getByTestId('film-caption')).toContainText('You can see 30 metres');
    // Never more than one subtitle line.
    await expect(page.getByTestId('film-caption')).toHaveCount(1);

    await seek(7);
    await expect(film).toHaveAttribute('data-beat', 'without');
    await expect(page.getByTestId('film-caption')).toContainText('Without Kohra Kavach');
    await seek(14);
    await expect(page.getByTestId('film-caption')).toContainText(
      'Same fog. Same road. With Kohra Kavach.',
    );
    // How it works: every step is a visual with a tiny label.
    await seek(18.5);
    await expect(page.getByTestId('film-label-detect')).toBeVisible();
    await expect(page.getByTestId('film-label-detect')).toContainText('GPS + motion sensors');
    await seek(27);
    await expect(page.getByTestId('film-label-iot')).toContainText('AWS IoT Core');
    await expect(page.getByTestId('film-label-iot')).toBeVisible();
    await expect(page.getByTestId('film-label-latency')).toContainText('190–290 ms');
    await expect(page.getByTestId('film-label-lambda')).toContainText('AWS Lambda');
    await expect(page.getByTestId('film-label-other')).toContainText('Other side: no alert');
    await expect(page.getByTestId('film-label-other')).toBeVisible();
    await seek(31);
    await expect(page.getByTestId('film-caption')).toHaveText(
      'आगे गाड़ियाँ रुकी हैं · Stopped vehicles ahead. 300 metres.',
    );
    await expect(page.getByTestId('film-label-iot')).toBeHidden();
    // Operator side.
    await seek(36.8);
    const op = page.getByTestId('film-operator');
    await expect(op).toBeVisible();
    await expect(op).toContainText('Incident opened · km 112');
    await expect(op).toContainText('Amazon SNS email');
    await expect(op).toContainText('Operator acknowledges');
    await expect(op).toContainText('AWS Step Functions workflow');
    // Result from the real Monte Carlo run, then the wordmark and one call to action.
    await seek(40);
    const result = page.getByTestId('film-result');
    await expect(result).toBeVisible();
    await expect(result).toContainText('92%');
    await expect(result).toContainText('16,800 simulated fog pile-ups on AWS');
    await expect(result).toContainText('17.4 → 1.46 collisions per pile-up at 30 m visibility');
    await expect(page.getByTestId('film-caption')).toHaveText(
      '16,800 simulated fog pile-ups on AWS: 92% fewer collisions.',
    );
    await seek(45);
    await expect(page.getByTestId('film-outro')).toBeVisible();
    await expect(page.getByTestId('film-cta')).toHaveAttribute('href', '/drive');
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true });
      await page.getByTestId('film-stage').screenshot({ path: join(shotDir, 'film-outro.png') });
    }
    // Replay starts again from the top; chapters jump.
    await page.getByTestId('film-replay').click();
    await expect(film).toHaveAttribute('data-status', 'playing');
    await expect(film).toHaveAttribute('data-beat', 'fog');
    await page.getByTestId('film-chapter-how').click();
    await expect(film).toHaveAttribute('data-beat', 'how');
  });

  test('explainer film: cinema mode is a clean 16:9 frame and Escape leaves it', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/?autoplay=0');
    await filmReady(page);
    await page.getByTestId('film-cinema').click();
    const box = await page.getByTestId('film-stage').boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    // No page chrome: the film covers the header.
    const covered = await page.evaluate(
      () => !!document.elementFromPoint(900, 30)?.closest('[data-testid="film"]'),
    );
    expect(covered).toBe(true);
    await page.keyboard.press('Escape');
    await expect
      .poll(async () => (await page.getByTestId('film-stage').boundingBox())?.width ?? 0)
      .toBeLessThan(1400);
    // The same clean frame straight from a link, for recording.
    await page.goto('/?cinema=1&autoplay=0');
    await filmReady(page);
    expect(await page.getByTestId('film-stage').boundingBox()).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
  });

  test('explainer film: Hindi subtitles and labels', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => localStorage.setItem('kk.lang', 'hi'));
    await page.goto('/?t=3');
    await filmReady(page);
    await expect(page.getByTestId('film-caption')).toContainText('घना कोहरा');
    await page.evaluate(() =>
      (window as unknown as { __kkFilm: { seek(t: number): void } }).__kkFilm.seek(27),
    );
    await expect(page.getByTestId('film-label-other')).toContainText('दूसरी ओर');
  });

  test('the film assets load and the scene renders without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const bad: string[] = [];
    page.on('pageerror', (e) => bad.push(e.message));
    page.on('response', (r) => {
      if (/\/(film|models)\//.test(r.url()) && !r.ok()) bad.push(`${r.status()} ${r.url()}`);
    });
    const sky = page.waitForResponse((r) => r.url().endsWith('/film/dawn_sky_1k.hdr'));
    await page.goto('/');
    await page.getByTestId('film-stage').scrollIntoViewIfNeeded();
    expect((await sky).ok()).toBe(true);
    await filmReady(page);
    await page.waitForTimeout(1500);
    expect(bad).toEqual([]);
  });

  test('reduced motion: the film does not start by itself; play and chapters still work', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto('/');
    const film = page.getByTestId('film');
    await filmReady(page);
    await expect(page.getByTestId('film-play')).toBeVisible();
    await expect(film).toHaveAttribute('data-status', 'idle');
    await page.getByTestId('film-chapter-result').click();
    await expect(film).toHaveAttribute('data-beat', 'result');
    await expect(film).toHaveAttribute('data-status', 'idle');
    await page.getByTestId('film-play').click();
    await expect(film).toHaveAttribute('data-status', 'playing');
    await context.close();
  });

  test('without WebGL the same story is told in words', async ({ browser }) => {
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
    await expect(page.getByText(/The 3D film needs WebGL/)).toBeVisible();
    const words = page.getByTestId('film-words');
    await expect(words).toHaveAttribute('open', '');
    await expect(words).toContainText('AWS IoT Core over MQTT');
    await expect(words).toContainText('92% fewer collisions');
    await context.close();
  });

  test('explainer film: sound toggle is visible, remembered, and the track is served', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/?autoplay=0');
    const film = page.getByTestId('film');
    await filmReady(page);
    const sound = page.getByTestId('film-sound');
    await expect(sound).toBeVisible();
    await expect(sound).toHaveAttribute('aria-pressed', 'true');
    await expect(sound).toHaveAccessibleName('Sound on');
    await sound.click();
    await expect(sound).toHaveAttribute('aria-pressed', 'false');
    await expect(film).toHaveAttribute('data-sound', 'off');
    await page.reload();
    await filmReady(page);
    await expect(page.getByTestId('film-sound')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('film-sound').click();
    await expect(page.getByTestId('film-sound')).toHaveAttribute('aria-pressed', 'true');
    // A click on Play starts the film; with sound on it is either playing or waiting for a tap.
    await page.getByTestId('film-stage').scrollIntoViewIfNeeded();
    await page.getByTestId('film-play').click();
    await expect(page.getByTestId('film')).toHaveAttribute('data-status', 'playing');
    await expect(page.getByTestId('film')).toHaveAttribute('data-sound', /^(on|blocked)$/);
    for (const lang of ['en', 'hi']) {
      const res = await page.request.get(`/film/audio/film-${lang}.mp3`);
      expect(res.ok()).toBe(true);
      expect(Number(res.headers()['content-length'] ?? 0)).toBeGreaterThan(200_000);
    }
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

  test('3D valley background rides the scroll and keeps text readable', async ({ page }) => {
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
    if (shotDir) {
      await page.waitForTimeout(2500);
      await page.screenshot({ path: join(shotDir, 'v4-landing-mid-scroll.png') });
    }
    // Exactly one story canvas besides the background one.
    await expect(page.getByRole('img', { name: /Simulated 3D film/ })).toHaveCount(1);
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
