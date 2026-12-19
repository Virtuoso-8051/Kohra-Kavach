/**
 * Rasterise the Kohra Kavach mark (public/favicon.svg) into the PWA icons with Playwright's
 * Chromium. Run from apps/web: `npm run icons`. Output: public/icons/*.png (committed).
 */
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const svg = await readFile(`${root}public/favicon.svg`, 'utf8');
const outDir = `${root}public/icons/`;
await mkdir(outDir, { recursive: true });

/** Haze gradient (haze-blue to mist-50) used behind maskable and Apple icons. */
const HAZE = 'linear-gradient(180deg, #C9D8EC 0%, #E4EBF3 55%, #F7F7F5 100%)';

const variants = [
  // "any" icons: transparent, the shield fills most of the square.
  { file: 'icon-192.png', size: 192, markScale: 0.94, background: 'transparent' },
  { file: 'icon-512.png', size: 512, markScale: 0.94, background: 'transparent' },
  // Maskable: full-bleed haze, mark inside the 80% safe circle.
  { file: 'maskable-192.png', size: 192, markScale: 0.58, background: HAZE },
  { file: 'maskable-512.png', size: 512, markScale: 0.58, background: HAZE },
  // Apple touch icon: opaque (iOS fills transparency with black).
  { file: 'apple-touch-icon.png', size: 180, markScale: 0.72, background: HAZE },
];

const browser = await chromium.launch();
try {
  for (const v of variants) {
    const page = await browser.newPage({
      viewport: { width: v.size, height: v.size },
      deviceScaleFactor: 1,
    });
    const mark = Math.round(v.size * v.markScale);
    await page.setContent(
      `<!doctype html><html><body style="margin:0;width:${v.size}px;height:${v.size}px;display:grid;place-items:center;background:${v.background}">` +
        `<div style="width:${mark}px;height:${mark}px">${svg.replace('<svg ', `<svg width="${mark}" height="${mark}" `)}</div>` +
        `</body></html>`,
    );
    await page.screenshot({
      path: `${outDir}${v.file}`,
      omitBackground: v.background === 'transparent',
    });
    await page.close();
    console.log(`wrote icons/${v.file}`);
  }
} finally {
  await browser.close();
}
