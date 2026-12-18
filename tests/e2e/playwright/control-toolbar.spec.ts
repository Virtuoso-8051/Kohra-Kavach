import { expect, test } from '@playwright/test';

/**
 * The Control Room toolbar (corridor selector, map style toggle, Follow) must lay out cleanly,
 * never overlapping, from tablets up to wide desktops. Screenshots are kept for review.
 */
const URL = '/control?mock=1&style=blank';
const WIDTHS: ReadonlyArray<[number, number]> = [
  [768, 1024],
  [1280, 800],
  [1440, 900],
  [1850, 1000],
  [1920, 1080],
];

for (const [width, height] of WIDTHS) {
  test(`toolbar does not overlap at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(URL);
    await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true', {
      timeout: 30_000,
    });
    const toolbar = page.getByTestId('control-toolbar');
    await expect(toolbar).toBeVisible();
    const boxes = await toolbar
      .locator('> *')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap =
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        expect(overlap, `toolbar items ${i} and ${j} overlap at ${width}px`).toBe(false);
      }
    }
    // Every control inside every group stays inside its group (no text spilling out).
    const spill = await toolbar.evaluate((tb) => {
      const out: string[] = [];
      for (const group of Array.from(tb.children)) {
        const g = group.getBoundingClientRect();
        for (const btn of Array.from(group.querySelectorAll('button'))) {
          const r = btn.getBoundingClientRect();
          if (r.right > g.right + 1 || r.left < g.left - 1) out.push(btn.textContent ?? '');
        }
      }
      return out;
    });
    expect(spill).toEqual([]);
    await page.screenshot({
      path: `test-results/control-toolbar-${width}.png`,
      clip: { x: 0, y: 0, width: Math.min(width, 1100), height: 220 },
    });
  });
}

test('the corridor selector lists the Locality Road and the map names the road', async ({ page }) => {
  await page.goto(URL);
  await expect(page.getByTestId('corridor-zone-street')).toBeVisible();
  await page.getByTestId('corridor-zone-street').click();
  await expect(page.getByTestId('control-page')).toHaveAttribute('data-corridor', 'zone-street');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Locality Road');
  await expect(page.getByTestId('control-map')).toHaveAttribute('data-ready', 'true');
});
