/** Fog in the current view: worst IMD category, lowest visibility, sources and a band strip. */
import { CloudFog } from 'lucide-react';
import { useMemo } from 'react';
import { FOG_LABEL_EN, fogRangeText } from '../../../lib/fog';
import { formatInt } from '../../../lib/format';
import { formatAgo } from '../geometry';
import { useControlStore } from '../store';
import { FOG_STRIP_COLOR, SOURCE_LABEL, summarizeFog, type FogSummary } from '../summary';
import { useNow } from './hooks';

const RANK = { CLEAR: 0, SHALLOW: 1, MODERATE: 2, DENSE: 3, VERY_DENSE: 4 } as const;

export function FogReadout({ corridorIds }: { corridorIds: readonly string[] }) {
  const fog = useControlStore((s) => s.fog);
  const now = useNow(5000);
  const sum = useMemo(() => {
    let best: FogSummary | null = null;
    for (const id of corridorIds) {
      const s = summarizeFog(fog[id]);
      if (s && (!best || RANK[s.worst] > RANK[best.worst])) best = s;
    }
    return best;
  }, [fog, corridorIds]);
  return (
    <section aria-labelledby="fog-h">
      <h2 id="fog-h" className="label-caps mb-2 px-1 text-ink-600">
        Fog in this view
      </h2>
      <div className="kk-card" data-testid="fog-readout">
        {!sum ? (
          <p className="text-[14px] text-ink-600">No fog estimate here yet.</p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <CloudFog className="size-7 text-brand-700" aria-hidden />
              <div>
                <p
                  className="text-[19px] font-medium leading-tight text-ink-900"
                  data-testid="fog-category"
                >
                  {FOG_LABEL_EN[sum.worst]}
                </p>
                <p className="tabular text-[12.5px] text-ink-600">
                  Lowest visibility {formatInt(sum.minVisibilityM)} m (±{' '}
                  {formatInt(sum.uncertaintyM)} m) · {fogRangeText(sum.worst)}
                </p>
              </div>
            </div>
            <div
              className="mt-3 flex h-2.5 overflow-hidden rounded-full border border-white/70"
              role="img"
              aria-label={`Fog along the road, ${sum.bandCount} segments of 2 km; worst ${FOG_LABEL_EN[sum.worst]}`}
            >
              {sum.strip.map((b) => (
                <span
                  key={b.band}
                  className="h-full flex-1"
                  style={{ background: FOG_STRIP_COLOR[b.category] }}
                />
              ))}
            </div>
            <p className="mt-2.5 text-[12.5px] text-ink-700">
              <span className="label-caps mr-2 text-ink-600">Sources</span>
              {sum.sources.length === 0
                ? 'none'
                : sum.sources.map((s) => SOURCE_LABEL[s]).join(', ')}
            </p>
            {sum.stations.length > 0 && (
              <ul className="mt-1.5 text-[12.5px] text-ink-700">
                {sum.stations.map((st) => (
                  <li key={st.icao} className="tabular">
                    {st.icao}: {formatInt(st.visibilityM)} m, {formatAgo(now, st.obsMs)}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
