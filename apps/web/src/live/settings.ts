/** Live-session settings chosen on the phone, remembered between visits. */
import type { RecordingRole } from '@kk/core/protocol';
import { create } from 'zustand';
import type { LiveMode } from './pipeline';

export interface LiveSettings {
  source: 'demo' | 'live';
  /** 'auto' = nearest corridor to the first GPS fix (default: test-highway-b). */
  corridor: string;
  mode: LiveMode;
  role: Extract<RecordingRole, 'LEAD' | 'FOLLOWER'>;
  /** 'auto' = map matching decides the carriageway; else a carriageway id of the corridor. */
  cw: string;
}

const KEY = 'kk.live.settings';
const DEFAULTS: LiveSettings = {
  source: 'demo',
  corridor: 'auto',
  mode: 'FIELD',
  role: 'FOLLOWER',
  cw: 'auto',
};

function read(): LiveSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<LiveSettings>;
    return {
      source: v.source === 'live' ? 'live' : 'demo',
      corridor:
        typeof v.corridor === 'string' && /^[a-z0-9-]{1,32}$/.test(v.corridor)
          ? v.corridor
          : 'auto',
      mode: v.mode === 'WALKING' || v.mode === 'NORMAL' ? v.mode : 'FIELD',
      role: v.role === 'LEAD' ? 'LEAD' : 'FOLLOWER',
      cw: typeof v.cw === 'string' && /^[a-z0-9-]{1,16}$/.test(v.cw) ? v.cw : 'auto',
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
    const { source, corridor, mode, role, cw } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ source, corridor, mode, role, cw }));
    } catch {
      /* storage unavailable */
    }
  },
}));
