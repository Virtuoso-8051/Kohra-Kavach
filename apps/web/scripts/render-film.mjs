/**
 * Renders the home-page explainer film frame by frame, at full quality, to a folder of images and
 * (if ffmpeg is on the PATH or given) an MP4. The film is a pure function of its clock, so this is
 * exact and smooth even on a laptop GPU that cannot play the full-quality film in real time.
 *
 *   npm run build -w @kk/web && npm run preview -w @kk/web          (in one terminal)
 *   node apps/web/scripts/render-film.mjs --out ./film-frames        (in another)
 *
 * Options: --url http://127.0.0.1:4173   --out <folder>   --fps 60   --lang en|hi
 *          --from 0 --to 54   --width 1920 --height 1080   --ffmpeg <path to ffmpeg>
 *
 * The frames and the video are build output: keep them out of the repository.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const url = arg('url', 'http://127.0.0.1:4173').replace(/\/$/, '');
const out = resolve(arg('out', './film-frames'));
const fps = Number(arg('fps', '60'));
const lang = arg('lang', 'en');
const width = Number(arg('width', '1920'));
const height = Number(arg('height', '1080'));
const from = Number(arg('from', '0'));
const to = Number(arg('to', '54'));
const ffmpeg = arg('ffmpeg', 'ffmpeg');

mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  channel: 'chromium',
  // Use the real GPU when there is one (the software renderer works too, only slower).
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: 1,
  serviceWorkers: 'block',
});
await context.addInitScript((l) => localStorage.setItem('kk.lang', l), lang);
// The landing page polls the live backend for its status pill; a render needs nothing from it.
await context.route(/amazonaws\.com/, (route) => route.abort());
const page = await context.newPage();
await page.goto(`${url}/?cinema=1&q=high&t=${from}`);
await page.waitForSelector('[data-testid="film"][data-ready="true"]', { timeout: 180_000 });
// A clean frame: no controls, no cursor, no page preloader.
await page.addStyleTag({
  content:
    '.film-bar,[data-testid="preloader"]{display:none!important}.film-cinema{cursor:none!important}',
});
await page.waitForTimeout(2500);

const frames = Math.round((to - from) * fps);
const started = Date.now();
for (let i = 0; i <= frames; i++) {
  const t = from + i / fps;
  await page.evaluate(
    (x) =>
      new Promise((done) => {
        window.__kkFilm.seek(x);
        // Two animation frames: the scene draws the new time, then React and the labels settle.
        requestAnimationFrame(() => requestAnimationFrame(() => done(null)));
      }),
    t,
  );
  await page.screenshot({
    path: join(out, `frame_${String(i).padStart(5, '0')}.jpg`),
    type: 'jpeg',
    quality: 94,
  });
  if (i % 120 === 0) {
    const perFrame = (Date.now() - started) / (i + 1);
    const left = Math.round(((frames - i) * perFrame) / 1000);
    console.log(`frame ${i}/${frames}  film ${t.toFixed(2)} s  about ${left} s left`);
  }
}
await browser.close();

const video = join(out, `kohra-kavach-film-${lang}.mp4`);
const made = spawnSync(
  ffmpeg,
  [
    '-y',
    '-framerate',
    String(fps),
    '-i',
    join(out, 'frame_%05d.jpg'),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '16',
    '-preset',
    'slow',
    '-movflags',
    '+faststart',
    video,
  ],
  { stdio: 'inherit' },
);
if (made.status === 0) console.log(`video: ${video}`);
else console.log(`frames are in ${out}; ffmpeg was not run (pass --ffmpeg <path> to make the MP4)`);
