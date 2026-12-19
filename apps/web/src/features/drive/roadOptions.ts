/**
 * Road choices shown in Drive (the Road chip and the Test-mode sheet): Automatic (default), one entry
 * per nodal zone (every street of the zone, followed street by street), and each mapped road that is
 * not part of a zone (the Yamuna Expressway demo road). A zone's streets are never listed one by one.
 * Zone names come from the deployed config when present (lib/zoneNames.ts), else the generic name.
 */
import type { Corridor } from '@kk/core/protocol';
import { useEffect, useState } from 'react';
import { loadZoneIndex, zoneOfCorridor, type CorridorIndexEntry, type ZoneIndexEntry } from '../../lib/corridors';
import type { Lang } from '../../lib/i18n';
import { useZoneDisplayNames, zoneLabel } from '../../lib/zoneNames';
import { useLiveStore } from '../../live/session';
import { ds } from './strings';

export interface RoadOption {
  id: string;
  title: string;
  sub: string;
}

/** The zone list (loaded once with the corridor index). */
export function useZones(): ZoneIndexEntry[] | null {
  const index = useLiveStore((s) => s.index);
  const [zones, setZones] = useState<ZoneIndexEntry[] | null>(null);
  useEffect(() => {
    let alive = true;
    void loadZoneIndex()
      .then((z) => alive && setZones(z))
      .catch(() => alive && setZones([]));
    return () => {
      alive = false;
    };
  }, [index]);
  return zones;
}

function cname(e: { name: string; nameHi?: string | undefined }, lang: Lang): string {
  return lang === 'hi' && e.nameHi ? e.nameHi : e.name;
}

/** Options for the road chooser, and a name for any choice or corridor. */
export function useRoadOptions(lang: Lang): {
  options: RoadOption[];
  /** Test mode (admin): also each member highway of a zone on its own, for rehearsals on one road. */
  testOptions: RoadOption[];
  choiceName: (choice: string) => string;
  roadName: (corridor: Pick<Corridor, 'id' | 'name' | 'nameHi'>) => string;
} {
  const index = useLiveStore((s) => s.index);
  const zones = useZones() ?? [];
  const names = useZoneDisplayNames();
  const memberOf = (id: string) => zones.find((z) => z.members.includes(id));
  const zoneName = (z: ZoneIndexEntry) => zoneLabel(z, names, lang);
  const options: RoadOption[] = [
    { id: 'auto', title: ds(lang, 'roadAuto'), sub: ds(lang, 'roadAutoHelp') },
    ...zones.map((z) => ({ id: z.id, title: zoneName(z), sub: ds(lang, 'roadZoneHelp', { n: z.streets }) })),
    ...(index ?? [])
      .filter((e: CorridorIndexEntry) => !memberOf(e.id))
      .map((e) => ({ id: e.id, title: cname(e, lang), sub: e.id === 'yamuna-exp' ? ds(lang, 'roadDemoHelp') : e.id })),
  ];
  const testOptions: RoadOption[] = [
    ...options,
    ...(index ?? [])
      .filter((e: CorridorIndexEntry) => memberOf(e.id))
      .map((e) => ({ id: e.id, title: `${cname(e, lang)} (${zoneName(memberOf(e.id)!)})`, sub: e.id })),
  ];
  const choiceName = (choice: string): string => {
    if (choice === 'auto') return ds(lang, 'roadAuto');
    const z = zones.find((x) => x.id === choice);
    if (z) return zoneName(z);
    const e = index?.find((x) => x.id === choice);
    return e ? cname(e, lang) : choice;
  };
  const roadName = (c: Pick<Corridor, 'id' | 'name' | 'nameHi'>): string => {
    const loaded = zoneOfCorridor(c.id);
    const z = loaded ? zones.find((x) => x.id === loaded.manifest.id) : memberOf(c.id);
    if (z) return zoneName(z);
    if (loaded) return zoneLabel(loaded.manifest, names, lang);
    return cname({ name: c.name, nameHi: c.nameHi }, lang);
  };
  return { options, testOptions, choiceName, roadName };
}
