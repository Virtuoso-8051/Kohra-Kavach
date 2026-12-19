/**
 * Corridor geometry for the Control Room. The app serves validated copies at /corridors/{id}.json
 * (see lib/corridors.ts); if that fails (404 before the other build step ran, or offline), the
 * committed data/corridors/*.json files are loaded lazily as a development fallback.
 */
import { loadCorridor } from '@kk/core/geo';
import type { Corridor } from '@kk/core/protocol';
import { useCallback, useEffect, useState } from 'react';
import { fetchCorridor, loadCorridorIndex, type CorridorIndexEntry } from '../../lib/corridors';
import { registerCorridor } from './vehicles';

const bundled = import.meta.glob('../../../../../data/corridors/*.json', {
  import: 'default',
}) as Record<string, () => Promise<unknown>>;

export async function loadControlCorridor(id: string): Promise<Corridor> {
  let corridor: Corridor;
  try {
    corridor = await fetchCorridor(id);
  } catch (primary) {
    const loader = Object.entries(bundled).find(([path]) => path.endsWith(`/${id}.json`))?.[1];
    if (!loader) throw primary;
    corridor = loadCorridor(await loader());
  }
  registerCorridor(corridor);
  return corridor;
}

/** Shown when the corridor index can't be loaded: the corridors we ship. */
export const FALLBACK_CORRIDORS: CorridorIndexEntry[] = [
  {
    id: 'nh22-east',
    name: 'NH-22 (Anisabad–Punpun)',
    nameHi: 'एनएच-22 (अनीसाबाद–पुनपुन)',
    bbox: [85.090587, 25.457387, 85.116224, 25.582846],
    carriageways: [],
  },
  {
    id: 'patna-gaya',
    name: 'Patna–Gaya Road (Sipara–Parsa)',
    nameHi: 'पटना–गया रोड (सिपारा–परसा)',
    bbox: [85.10899, 25.523245, 85.127969, 25.579499],
    carriageways: [],
  },
  {
    id: 'pupun-road',
    name: 'Pupun Road (Sipara)',
    nameHi: 'पुनपुन रोड (सिपारा)',
    bbox: [85.123177, 25.563616, 85.127969, 25.579498],
    carriageways: [],
  },
  {
    id: 'yamuna-exp',
    name: 'Yamuna Expressway',
    nameHi: 'यमुना एक्सप्रेसवे',
    bbox: [77.498, 27.223, 78.121, 28.448],
    carriageways: [],
  },
];

export function useCorridorIndex(): CorridorIndexEntry[] {
  const [entries, setEntries] = useState<CorridorIndexEntry[]>(FALLBACK_CORRIDORS);
  useEffect(() => {
    let alive = true;
    loadCorridorIndex()
      .then((list) => {
        if (alive && list.length > 0) setEntries(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return entries;
}

export type CorridorLoad =
  | { status: 'loading'; corridor: null }
  | { status: 'ready'; corridor: Corridor }
  | { status: 'error'; corridor: null; message: string };

/** Loads one corridor; keeps showing the previous one while the next loads. */
export function useCorridor(id: string): CorridorLoad & { retry(): void } {
  const [state, setState] = useState<CorridorLoad>({ status: 'loading', corridor: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    loadControlCorridor(id)
      .then((corridor) => alive && setState({ status: 'ready', corridor }))
      .catch((err: unknown) => {
        if (!alive) return;
        setState({
          status: 'error',
          corridor: null,
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      alive = false;
    };
  }, [id, attempt]);
  const retry = useCallback(() => {
    setState({ status: 'loading', corridor: null });
    setAttempt((n) => n + 1);
  }, []);
  // While another corridor loads, `state` still holds the old corridor until the promise settles.
  return { ...state, retry };
}
