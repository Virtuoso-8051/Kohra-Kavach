import { useCallback, useEffect, useState } from 'react';
import { approximateLocationFromTimeZone, isNightAt } from '../../lib/solar';

export type PaletteMode = 'auto' | 'day' | 'night';
export type Palette = 'day' | 'night';

const MODE_KEY = 'kk.drive.paletteMode';
/** index.html reads this key to paint a dark first frame. */
const EFFECTIVE_KEY = 'kk.drive.palette';
const NEXT: Record<PaletteMode, PaletteMode> = { auto: 'night', night: 'day', day: 'auto' };
const BACKGROUND: Record<Palette, string> = { day: '#f7f7f5', night: '#05070a' };

function readMode(): PaletteMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'auto' || v === 'day' || v === 'night') return v;
  } catch {
    /* storage unavailable */
  }
  return 'auto';
}

function fallbackLocation() {
  return approximateLocationFromTimeZone(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    -new Date().getTimezoneOffset(),
  );
}

/**
 * Day or night palette for Drive mode: automatic after local sunset (position from the drive, else
 * from the device time zone), with a manual override that cycles auto, night, day.
 */
export function useDrivePalette(location: { lat: number; lon: number } | null) {
  const [mode, setMode] = useState<PaletteMode>(readMode);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const lat = location?.lat;
  const lon = location?.lon;
  const loc = lat !== undefined && lon !== undefined ? { lat, lon } : fallbackLocation();
  const palette: Palette =
    mode === 'auto' ? (isNightAt(now, loc.lat, loc.lon) ? 'night' : 'day') : mode;

  useEffect(() => {
    try {
      localStorage.setItem(EFFECTIVE_KEY, palette);
    } catch {
      /* storage unavailable */
    }
    const html = document.documentElement;
    html.removeAttribute('data-boot');
    const previousBg = html.style.backgroundColor;
    html.style.backgroundColor = BACKGROUND[palette];
    const meta = document.querySelector('meta[name="theme-color"]');
    const previousTheme = meta?.getAttribute('content') ?? null;
    meta?.setAttribute('content', BACKGROUND[palette]);
    return () => {
      html.style.backgroundColor = previousBg;
      if (previousTheme !== null) meta?.setAttribute('content', previousTheme);
    };
  }, [palette]);

  const cycle = useCallback(() => {
    setMode((m) => {
      const next = NEXT[m];
      try {
        localStorage.setItem(MODE_KEY, next);
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  return { mode, palette, cycle };
}
