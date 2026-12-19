/**
 * Display names of the nodal zones. The repository carries only generic names ("Nodal Zone 1");
 * the deployed /config.json may add optional `zoneDisplayName` / `zoneDisplayNameHi` (written by
 * tools/web-config from a git-ignored private file), which win when present. The shared
 * RuntimeConfig schema does not carry them, so the raw file is read once here.
 */
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { Lang } from './i18n';

const DisplayNames = z.object({
  zoneDisplayName: z.string().trim().min(1).max(80).optional().catch(undefined),
  zoneDisplayNameHi: z.string().trim().min(1).max(80).optional().catch(undefined),
});
export type ZoneDisplayNames = z.infer<typeof DisplayNames>;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let namesPromise: Promise<ZoneDisplayNames> | null = null;

/** The optional display names from /config.json ({} when absent or unreadable). Loaded once. */
export function loadZoneDisplayNames(
  fetchImpl: FetchLike = (i, n) => fetch(i, n),
): Promise<ZoneDisplayNames> {
  namesPromise ??= (async () => {
    try {
      const res = await fetchImpl('/config.json', {
        cache: 'no-cache',
        headers: { accept: 'application/json' },
      });
      if (!res.ok || (res.headers.get('content-type') ?? '').includes('text/html')) return {};
      const p = DisplayNames.safeParse(JSON.parse(await res.text()));
      return p.success ? p.data : {};
    } catch {
      return {};
    }
  })();
  return namesPromise;
}

/** Name to show for a zone: the configured display name, else the zone's generic name. */
export function zoneLabel(
  zone: { name: string; nameHi?: string | undefined },
  names: ZoneDisplayNames,
  lang: Lang,
): string {
  if (lang === 'hi') return names.zoneDisplayNameHi ?? names.zoneDisplayName ?? zone.nameHi ?? zone.name;
  return names.zoneDisplayName ?? zone.name;
}

/** The display names (re-renders once /config.json has been read). */
export function useZoneDisplayNames(): ZoneDisplayNames {
  const [names, setNames] = useState<ZoneDisplayNames>({});
  useEffect(() => {
    let alive = true;
    void loadZoneDisplayNames().then((n) => alive && setNames(n));
    return () => {
      alive = false;
    };
  }, []);
  return names;
}
