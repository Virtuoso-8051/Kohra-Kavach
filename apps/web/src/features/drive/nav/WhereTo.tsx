/**
 * "Where to?": destination search (Amazon Location Places, biased to my position, India), then the
 * route summary (distance, time, major roads) with a clear button. Start is always my current
 * position. Keyboard: arrows move through the suggestions, Enter picks, Escape closes.
 */
import { Loader2, MapPin, Navigation, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { distanceParts } from '../../../lib/format';
import type { Lang } from '../../../lib/i18n';
import { useSensorStore } from '../../../live/sensorHub';
import { ds } from '../strings';
import {
  resolveSuggestion,
  suggestPlaces,
  type LocationApiConfig,
  type PlaceSuggestion,
} from './locationApi';
import { clearNavigation, navigateTo, retryRoute, useNavStore } from './navStore';

const DEBOUNCE_MS = 300;

export function formatEta(lang: Lang, s: number): string {
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return ds(lang, 'min', { n: min });
  const h = Math.floor(min / 60);
  return ds(lang, 'hmin', { h, m: min % 60 });
}

export function WhereTo({
  lang,
  api,
  onActivate,
}: {
  lang: Lang;
  api: LocationApiConfig | null;
  /** First focus: start GPS (inside the user gesture) so the search and route know where I am. */
  onActivate: () => void;
}) {
  const status = useNavStore((s) => s.status);
  const dest = useNavStore((s) => s.destination);
  const route = useNavStore((s) => s.route);
  const error = useNavStore((s) => s.error);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PlaceSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const activated = useRef(false);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!api || text.trim().length < 2) {
      setItems([]);
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    const id = window.setTimeout(() => {
      const g = useSensorStore.getState().gps.last;
      suggestPlaces(api, text, g ? { lat: g.lat, lon: g.lon } : null, lang, ac.signal)
        .then((r) => {
          setItems(r);
          setActive(r.length ? 0 : -1);
          setSearchError(null);
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          setItems([]);
          setSearchError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      ac.abort();
      window.clearTimeout(id);
    };
  }, [api, text, lang]);

  const pick = async (s: PlaceSuggestion) => {
    if (!api) return;
    setOpen(false);
    setText(s.title);
    inputRef.current?.blur();
    try {
      const g = useSensorStore.getState().gps.last;
      const place = await resolveSuggestion(api, s, g ? { lat: g.lat, lon: g.lon } : null, lang);
      await navigateTo(place);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : String(err));
    }
  };

  const clear = () => {
    clearNavigation();
    setText('');
    setItems([]);
    setSearchError(null);
  };

  if (!api) return null;

  // Route chosen (or being calculated): the summary card replaces the search box.
  if (dest) {
    const d = route ? distanceParts(route.distanceM) : null;
    return (
      <div
        className="kk-glass flex items-center gap-3 rounded-[18px] px-3 py-2"
        data-testid="nav-summary"
        data-status={status}
      >
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#2f6fed] text-white">
          <Navigation className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-[16px] font-bold" data-testid="nav-dest">
            {dest.title}
          </p>
          <p className="truncate text-[14px] text-d-muted" data-testid="nav-eta" aria-live="polite">
            {status === 'routing'
              ? ds(lang, 'routing')
              : status === 'error'
                ? error === 'no-fix'
                  ? ds(lang, 'routeWaitFix')
                  : ds(lang, 'routeFailed')
                : route && d
                  ? `${d.value} ${d.unit} · ${formatEta(lang, route.durationS)}${route.roads.length ? ` · ${route.roads.slice(0, 2).join(', ')}` : ''}`
                  : ''}
          </p>
        </div>
        {status === 'routing' && <Loader2 className="size-5 animate-spin" aria-hidden />}
        {status === 'error' && error !== 'no-fix' && (
          <button
            type="button"
            onClick={() => void retryRoute()}
            className="min-h-11 rounded-[12px] px-2 text-[14px] font-semibold underline"
          >
            {ds(lang, 'permRetry')}
          </button>
        )}
        <button
          type="button"
          onClick={clear}
          aria-label={ds(lang, 'clearRoute')}
          data-testid="nav-clear"
          className="kk-glass-btn shrink-0"
        >
          <X className="size-5" aria-hidden />
        </button>
      </div>
    );
  }

  const showList = open && text.trim().length >= 2;
  return (
    <div className="relative" data-testid="where-to">
      <label className="kk-glass flex min-h-[52px] items-center gap-2 rounded-[18px] px-3">
        <Search className="size-5 shrink-0 text-d-muted" aria-hidden />
        <span className="sr-only">{ds(lang, 'whereTo')}</span>
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          enterKeyHint="search"
          autoComplete="off"
          placeholder={ds(lang, 'whereTo')}
          value={text}
          data-testid="where-to-input"
          onFocus={() => {
            setOpen(true);
            if (!activated.current) {
              activated.current = true;
              onActivate();
            }
          }}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(items.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && items[active]) {
              e.preventDefault();
              void pick(items[active]);
            } else if (e.key === 'Escape') setOpen(false);
          }}
          className="min-w-0 flex-1 bg-transparent text-[18px] font-semibold outline-none placeholder:font-semibold placeholder:text-d-muted"
        />
        {loading && <Loader2 className="size-5 shrink-0 animate-spin text-d-muted" aria-hidden />}
      </label>
      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label={ds(lang, 'whereTo')}
          data-testid="where-to-list"
          className="kk-glass absolute inset-x-0 top-full z-20 mt-1 max-h-[50svh] overflow-y-auto rounded-[16px] py-1"
        >
          {items.map((s, i) => (
            <li
              key={s.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              data-testid="where-to-option"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick(s)}
              className={`flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 ${i === active ? 'bg-black/10' : ''}`}
            >
              <MapPin className="size-5 shrink-0 text-d-muted" aria-hidden />
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-[16px] font-semibold">{s.title}</span>
                {s.subtitle && (
                  <span className="block truncate text-[13px] text-d-muted">{s.subtitle}</span>
                )}
              </span>
            </li>
          ))}
          {!loading && items.length === 0 && (
            <li className="px-3 py-2 text-[14px] text-d-muted">
              {searchError ? ds(lang, 'searchFailed') : ds(lang, 'noResults')}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
