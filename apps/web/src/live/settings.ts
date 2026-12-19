/**
 * Drive settings remembered between visits: the road choice (the "Road" chip before Start, also in
 * the Test-mode sheet) and the Test-mode thresholds. There is no Lead/Follower role: every phone
 * reports its own stops and is warned about stops ahead.
 */
import { create } from 'zustand';
import type { LiveMode } from './pipeline';

export interface LiveSettings {
  /** Drive is always live since v3 (the scripted demo has no UI entry); kept for stored settings. */
  source: 'demo' | 'live';
  /**
   * 'auto' = the corridor I am on (nearest to the first fix, then followed during the journey);
   * otherwise a fixed corridor id.
   */
  corridor: string;
  mode: LiveMode;
  /** Always 'auto' (map matching decides the carriageway); kept for the pipeline's test hook. */
  cw: string;
}

const KEY = 'kk.live.settings';
/**
 * Stored format version. v2 (19 Dec): the road became a visible choice with Automatic as default, so
 * a road fixed in an older Test-mode sheet is not silently forced on a normal journey.
 */
const VERSION = 2;
const DEFAULTS: LiveSettings = {
  source: 'live',
  corridor: 'auto',
  mode: 'FIELD',
  cw: 'auto',
};

function read(): LiveSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<LiveSettings> & { v?: number };
    return {
      source: 'live',
      corridor:
        v.v === VERSION && typeof v.corridor === 'string' && /^[a-z0-9-]{1,32}$/.test(v.corridor)
          ? v.corridor
          : 'auto',
      mode: v.mode === 'WALKING' || v.mode === 'NORMAL' ? v.mode : 'FIELD',
      // The manual direction choice was removed after the 18 Dec field walk (a stale "sb" choice
      // projected a phone walking north onto the wrong carriageway): always automatic.
      cw: 'auto',
    };
  } catch {
    return DEFAULTS;
  }
}

interface SettingsStore extends LiveSettings {
  set: (patch: Partial<LiveSettings>) => void;
}

export const useLiveSettings = create<SettingsStore>((set, get) => ({
  ...read(),
  set: (patch) => {
    set(patch);
    const { source, corridor, mode, cw } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ v: VERSION, source, corridor, mode, cw }));
    } catch {
      /* storage unavailable */
    }
  },
}));
