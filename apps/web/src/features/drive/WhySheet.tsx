import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatFixed } from '../../lib/format';
import { t, type Lang } from '../../lib/i18n';
import type { AlertView } from './types';

const fmt = (n: number): string =>
  Number.isFinite(n) ? formatFixed(n, Math.abs(n) >= 100 ? 0 : 1) : '∞';

/** "Why this alert?": the inputs, formulas, rule checks and parameters behind the current level. */
export function WhySheet({
  alert,
  lang,
  onClose,
}: {
  alert: AlertView;
  lang: Lang;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const ex = alert.explanation;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center" data-testid="why-sheet">
      <button
        type="button"
        aria-label={t(lang, 'why.close')}
        tabIndex={-1}
        className="absolute inset-0 bg-black/55"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="why-title"
        className="relative max-h-[88svh] w-full max-w-2xl overflow-y-auto rounded-t-[14px] border border-d-border bg-d-surface p-5 pb-[max(20px,env(safe-area-inset-bottom))] text-d-text shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="why-title" className="text-[24px] font-semibold leading-tight">
              {t(lang, 'why.title')}
            </h2>
            <p className="mt-1 text-[15px] text-d-muted">
              {t(lang, `level.${alert.level}` as 'level.NONE')} ·{' '}
              {alert.source === 'DEMO' ? t(lang, 'chip.demo') : 'Live'}
              {alert.hazard &&
                ` · ${alert.hazard.path === 'FAST' ? t(lang, 'drive.path.fast') : t(lang, 'drive.path.confirm')}`}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t(lang, 'why.close')}
            className="inline-flex size-12 shrink-0 items-center justify-center rounded-[4px] border border-d-border"
          >
            <X className="size-6" aria-hidden />
          </button>
        </div>

        {ex ? (
          <div className="mt-5 space-y-6 text-[16px]">
            <Block title={t(lang, 'why.rules')}>
              <ul className="space-y-2">
                {ex.rules.map((r) => (
                  <li key={r.rule} className="flex items-start gap-2" data-satisfied={r.satisfied}>
                    <span
                      aria-hidden
                      className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${r.satisfied ? 'bg-d-text text-d-bg' : 'border border-d-border text-d-muted'}`}
                    >
                      {r.satisfied ? '✓' : '·'}
                    </span>
                    <span>
                      <span className="label-caps mr-2 text-d-muted">{r.level}</span>
                      <span className="font-mono text-[14px]">{r.rule}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Block>
            <Block title={t(lang, 'why.inputs')}>
              <Table
                rows={ex.inputs.map((i) => [
                  `${i.symbol}  ${i.label}`,
                  `${fmt(i.value)} ${i.unit}`,
                ])}
              />
            </Block>
            <Block title={t(lang, 'why.maths')}>
              <ul className="space-y-1 font-mono text-[14px]">
                {ex.formulas.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </Block>
            <Block title={t(lang, 'why.params')}>
              <Table
                rows={ex.thresholds.map((i) => [
                  `${i.symbol}  ${i.label}`,
                  `${fmt(i.value)} ${i.unit}`,
                ])}
              />
              <p className="mt-2 text-[13px] text-d-muted">
                Visibility {Math.round(alert.visibilityM)} m · safe speed{' '}
                {formatFixed(alert.safeSpeedMps * 3.6, 0)} km/h · {alert.params.reactionTimeS} s /{' '}
                {alert.params.decelSafeSpeedMps2} m/s²
              </p>
            </Block>
          </div>
        ) : (
          <p className="mt-5 text-[16px] text-d-muted">{t(lang, 'drive.none.title')}</p>
        )}
      </div>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="label-caps mb-2 text-d-muted">{title}</h3>
      {children}
    </section>
  );
}

function Table({ rows }: { rows: ReadonlyArray<readonly [string, string]> }) {
  return (
    <dl className="divide-y divide-d-border rounded-[4px] border border-d-border">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-4 px-3 py-2">
          <dt className="text-[14px] text-d-muted">{k}</dt>
          <dd className="tabular whitespace-nowrap text-[15px] font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
