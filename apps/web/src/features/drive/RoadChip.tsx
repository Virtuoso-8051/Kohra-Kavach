/**
 * Road choice before Start: a chip "Road: Automatic · <nearest> ▾" that opens the list of mapped
 * Kohra Kavach roads. Automatic (the default) follows the road I am on and switches during the
 * journey; a fixed road is used as chosen. Nothing is chosen silently.
 */
import { Check, ChevronDown, Route } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import { loadCorridorIndex } from '../../lib/corridors';
import type { Lang } from '../../lib/i18n';
import { selectCorridor, useLiveStore } from '../../live/session';
import { useLiveSettings } from '../../live/settings';
import { Sheet } from './Sheet';
import { ds } from './strings';

export function RoadChip({ lang, disabled }: { lang: Lang; disabled?: boolean }) {
  const choice = useLiveSettings((s) => s.corridor);
  const setSettings = useLiveSettings((s) => s.set);
  const index = useLiveStore((s) => s.index);
  const corridor = useLiveStore((s) => s.corridor);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // The list of mapped roads is needed before any session (the pre-flight loads it otherwise).
  useEffect(() => {
    if (index) return;
    void loadCorridorIndex()
      .then((i) => useLiveStore.setState({ index: i, indexError: null }))
      .catch(() => undefined);
  }, [index]);
  const name = (id: string) => {
    const e = index?.find((x) => x.id === id);
    return e ? (lang === 'hi' && e.nameHi ? e.nameHi : e.name) : id;
  };
  const label =
    choice === 'auto'
      ? corridor
        ? ds(lang, 'roadAutoNamed', { name: name(corridor.id) })
        : ds(lang, 'roadAuto')
      : name(choice);

  const choose = (id: string) => {
    setSettings({ corridor: id });
    void selectCorridor({ corridor: id });
    setOpen(false);
  };

  const options = [
    { id: 'auto', title: ds(lang, 'roadAuto'), sub: ds(lang, 'roadAutoHelp') },
    ...(index ?? []).map((e) => ({ id: e.id, title: name(e.id), sub: e.id })),
  ];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-haspopup="dialog"
        data-testid="road-chip"
        data-choice={choice}
        className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-full border border-d-border bg-d-surface px-3 text-[15px] font-semibold disabled:opacity-50"
      >
        <Route className="size-4 shrink-0" aria-hidden />
        <span className="shrink-0 text-d-muted">{ds(lang, 'road')}:</span>
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown className="size-4 shrink-0" aria-hidden />
      </button>
      {open && (
        <Sheet title={ds(lang, 'roadSheet')} onClose={close} testId="road-sheet">
          <ul className="flex flex-col gap-2" role="radiogroup" aria-label={ds(lang, 'road')}>
            {options.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={choice === o.id}
                  onClick={() => choose(o.id)}
                  data-testid={`road-option-${o.id}`}
                  className={cn(
                    'flex min-h-14 w-full items-center gap-3 rounded-[8px] border px-3 py-2 text-left',
                    choice === o.id
                      ? 'border-d-text bg-d-btn-bg text-d-btn-fg'
                      : 'border-d-border bg-d-surface',
                  )}
                >
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block text-[17px] font-semibold">{o.title}</span>
                    <span className="block text-[13px] opacity-75">{o.sub}</span>
                  </span>
                  {choice === o.id && <Check className="size-5 shrink-0" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </>
  );
}
