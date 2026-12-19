/**
 * Admin Test mode switch. Hidden from drivers: it appears with `?dev=1` in the URL (remembered on
 * this phone) or after tapping the version label 5 times; `?dev=0` hides it again. Test mode is
 * the only place where journeys are recorded and uploaded.
 */
import { create } from 'zustand';

const KEY = 'kk.dev';
/** Taps on the version label that unlock Test mode. */
export const DEV_TAPS = 5;
/** Taps must follow each other within this time (ms). */
const TAP_GAP_MS = 1500;

function initial(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('dev');
    if (q === '1') localStorage.setItem(KEY, '1');
    if (q === '0') localStorage.removeItem(KEY);
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

interface DevState {
  enabled: boolean;
  taps: number;
  lastTapMs: number;
  /** One tap on the version label; returns true when this tap unlocked Test mode. */
  tap: () => boolean;
  disable: () => void;
}

export const useDevMode = create<DevState>((set, get) => ({
  enabled: initial(),
  taps: 0,
  lastTapMs: 0,
  tap: () => {
    const now = Date.now();
    const s = get();
    if (s.enabled) return false;
    const taps = now - s.lastTapMs <= TAP_GAP_MS ? s.taps + 1 : 1;
    if (taps >= DEV_TAPS) {
      try {
        localStorage.setItem(KEY, '1');
      } catch {
        /* storage unavailable: enabled for this visit */
      }
      set({ enabled: true, taps: 0, lastTapMs: now });
      return true;
    }
    set({ taps, lastTapMs: now });
    return false;
  },
  disable: () => {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* storage unavailable */
    }
    set({ enabled: false, taps: 0 });
  },
}));
