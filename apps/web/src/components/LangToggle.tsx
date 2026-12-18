import { useLangStore, type Lang } from '../lib/i18n';
import { cn } from '../lib/cn';

const OPTIONS: ReadonlyArray<{ lang: Lang; label: string; aria: string }> = [
  { lang: 'hi', label: 'हिंदी', aria: 'हिंदी' },
  { lang: 'en', label: 'English', aria: 'English' },
];

/** हिंदी / English switch. `large` is the 56 px Drive-mode variant. */
export function LangToggle({ large = false, className }: { large?: boolean; className?: string }) {
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  return (
    <div
      role="group"
      aria-label="Language / भाषा"
      className={cn(
        'inline-flex overflow-hidden rounded-[2px] border',
        large ? 'border-d-border bg-d-surface' : 'border-mist-300 bg-white',
        className,
      )}
    >
      {OPTIONS.map((o) => {
        const active = o.lang === lang;
        return (
          <button
            key={o.lang}
            type="button"
            lang={o.lang}
            aria-pressed={active}
            aria-label={o.aria}
            data-testid={`lang-${o.lang}`}
            onClick={() => setLang(o.lang)}
            className={cn(
              'px-3 font-medium transition-colors',
              large ? 'min-h-12 min-w-14 text-[16px]' : 'min-h-10 text-[14px]',
              active
                ? large
                  ? 'bg-d-text text-d-bg'
                  : 'bg-ink-900 text-white'
                : large
                  ? 'text-d-muted hover:text-d-text'
                  : 'text-ink-600 hover:text-ink-900',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
