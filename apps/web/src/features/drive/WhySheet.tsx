import { mpsToKmh } from '@kk/core/alert';
import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatFixed } from '../../lib/format';
import { t, type Lang } from '../../lib/i18n';
import { FOLLOW_PARAMS, type FollowState } from '../../live/following';
import { beaconText } from './Beacon';
import type { Beacon } from './beaconState';
import type { AlertView } from './types';

const fmt = (n: number): string =>
  Number.isFinite(n) ? formatFixed(n, Math.abs(n) >= 100 ? 0 : 1) : '∞';

const W = {
  now: { en: 'Right now', hi: 'अभी' },
  colours: { en: 'What the colours mean', hi: 'रंगों का मतलब' },
  green: {
    en: 'GREEN: no stopped vehicle reported ahead on your road and direction within {r} km, and at least {g} s to the vehicle in front.',
    hi: 'हरा: आपकी सड़क और दिशा में {r} किमी तक कोई रुका वाहन नहीं, और आगे वाले वाहन से कम से कम {g} सेकंड की दूरी।',
  },
  amber: {
    en: 'AMBER: a stopped vehicle is reported ahead (within {r} km) but you can still stop comfortably: t* > {tw} s and d_eff > D_comf(v) + {mw} m. Also amber when the vehicle in front is less than {g} s away.',
    hi: 'पीला: आगे ({r} किमी के अंदर) रुका वाहन है, पर आप आराम से रुक सकते हैं: t* > {tw} सेकंड और d_eff > D_comf(v) + {mw} मी। आगे वाला वाहन {g} सेकंड से पास हो तब भी पीला।',
  },
  red: {
    en: 'RED (act now): the stop point is inside your braking budget: t* <= {tw} s or d_eff <= D_comf(v) + {mw} m. Fast pulse "Brake now" when d_eff <= D_emg(v) + {mc} m, or when the vehicle in front is less than {c} s away.',
    hi: 'लाल (अभी कदम उठाएँ): रुकने की जगह आपके ब्रेक बजट के अंदर है: t* <= {tw} सेकंड या d_eff <= D_comf(v) + {mw} मी। तेज़ धड़कन "तुरंत ब्रेक" जब d_eff <= D_emg(v) + {mc} मी, या आगे वाला वाहन {c} सेकंड से पास हो।',
  },
  grey: {
    en: 'GREY (paused): no connection, no GPS fix or no Kohra Kavach road: nothing can warn you, so it never shows green.',
    hi: 'स्लेटी (रुका): कनेक्शन, GPS या कोहरा कवच सड़क नहीं: चेतावनी नहीं आ सकती, इसलिए कभी हरा नहीं दिखता।',
  },
  distance: {
    en: 'The number is the distance along the road to the stopped vehicle or queue tail (d_eff = v · t* when red: where you will meet a queue that grows towards you; equal to the gap for a stopped vehicle).',
    hi: 'संख्या सड़क के साथ रुके वाहन या कतार के आख़िरी वाहन तक की दूरी है (लाल में d_eff = v · t*: जहाँ आप आपकी ओर बढ़ती कतार से मिलेंगे; रुके वाहन के लिए यही दूरी)।',
  },
  safeTitle: { en: 'Safe speed in fog', hi: 'कोहरे में सुरक्षित गति' },
  safeShown: {
    en: 'Shown: {v} km/h is below the road limit of {l} km/h, so visibility is what limits you.',
    hi: 'दिख रही है: {v} किमी/घंटा सड़क सीमा {l} किमी/घंटा से कम है, यानी दृश्यता आपको सीमित करती है।',
  },
  safeHidden: {
    en: 'Not shown: with this visibility the formula allows {v} km/h, above the road limit of {l} km/h. Fog is not limiting you ("Clear").',
    hi: 'नहीं दिख रही: इस दृश्यता में सूत्र {v} किमी/घंटा देता है, जो सड़क सीमा {l} किमी/घंटा से ज़्यादा है। कोहरा सीमित नहीं कर रहा ("साफ़")।',
  },
  safeUnknown: {
    en: 'No visibility estimate for this road yet.',
    hi: 'इस सड़क का दृश्यता अनुमान अभी नहीं।',
  },
  follow: {
    en: 'Vehicle in front: {gap} m, {s} s at your speed (keep {g} s = {keep} m).',
    hi: 'आगे वाला वाहन: {gap} मी, आपकी गति पर {s} सेकंड ({g} सेकंड = {keep} मी रखें)।',
  },
} as const;

function w(lang: Lang, id: keyof typeof W, vars: Record<string, string | number> = {}): string {
  return W[id][lang].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/**
 * "Why this alert?": the beacon's current state, the rule behind each colour with the registry
 * numbers, the formulas and rule checks of the current hazard, and the fog safe speed.
 */
export function WhySheet({
  alert,
  beacon,
  follow,
  limitMps,
  safeKmh,
  lang,
  onClose,
}: {
  alert: AlertView | null;
  beacon: Beacon;
  follow: FollowState;
  /** Road speed limit used for the safe-speed display (m/s). */
  limitMps: number;
  safeKmh: number | null;
  lang: Lang;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const ex = alert?.explanation ?? null;
  const p = alert?.params;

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

  const vars = p
    ? {
        r: formatFixed(p.advisoryRangeM / 1000, 0),
        tw: p.warningHorizonS,
        mw: p.warningMarginM,
        mc: p.criticalMarginM,
        g: FOLLOW_PARAMS.safeGapS,
        c: FOLLOW_PARAMS.criticalGapS,
      }
    : null;
  const vis = alert?.visibilityM ?? Infinity;
  const vSafe = alert?.safeSpeedMps ?? Infinity;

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
              {t(lang, `level.${beacon.level}` as 'level.NONE')} · Live
              {alert?.hazard &&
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

        <div className="mt-5 space-y-6 text-[16px]">
          <Block title={w(lang, 'now')}>
            <p className="font-semibold" data-testid="why-now" data-tone={beacon.tone}>
              {beacon.tone} · {beaconText(lang, beacon.line)}
              {beacon.distanceM !== null && ` · ${fmt(beacon.distanceM)} m`}
              {beacon.timeS !== null && ` · t* ${beacon.timeS} s`}
            </p>
            {follow.gapM !== null &&
              follow.timeGapS !== null &&
              follow.recommendedGapM !== null && (
                <p className="mt-1 text-[15px] text-d-muted">
                  {w(lang, 'follow', {
                    gap: fmt(follow.gapM),
                    s: follow.timeGapS.toFixed(1),
                    g: FOLLOW_PARAMS.safeGapS,
                    keep: fmt(follow.recommendedGapM),
                  })}
                </p>
              )}
          </Block>

          {vars && (
            <Block title={w(lang, 'colours')}>
              <ul className="space-y-2 text-[15px] leading-snug" data-testid="why-rules">
                <li>{w(lang, 'green', vars)}</li>
                <li>{w(lang, 'amber', vars)}</li>
                <li>{w(lang, 'red', vars)}</li>
                <li>{w(lang, 'grey')}</li>
                <li className="text-d-muted">{w(lang, 'distance')}</li>
              </ul>
            </Block>
          )}

          {ex && (
            <>
              <Block title={t(lang, 'why.rules')}>
                <ul className="space-y-2">
                  {ex.rules.map((r) => (
                    <li
                      key={r.rule}
                      className="flex items-start gap-2"
                      data-satisfied={r.satisfied}
                    >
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
            </>
          )}

          {p && (
            <Block title={w(lang, 'safeTitle')}>
              <p className="font-mono text-[14px]">v_safe(V) = b · ( −t_r + √(t_r² + 2V / b) )</p>
              <p className="mt-1 text-[14px] text-d-muted">
                V = {Number.isFinite(vis) ? `${Math.round(vis)} m` : '–'} · t_r = {p.reactionTimeS}{' '}
                s · b = {p.decelSafeSpeedMps2} m/s² → v_safe ={' '}
                {Number.isFinite(vSafe) ? `${formatFixed(mpsToKmh(vSafe), 0)} km/h` : '–'}
              </p>
              <p className="mt-1 text-[15px]" data-testid="why-safe">
                {!Number.isFinite(vSafe)
                  ? w(lang, 'safeUnknown')
                  : safeKmh !== null
                    ? w(lang, 'safeShown', { v: safeKmh, l: Math.round(mpsToKmh(limitMps)) })
                    : w(lang, 'safeHidden', {
                        v: Math.round(mpsToKmh(vSafe)),
                        l: Math.round(mpsToKmh(limitMps)),
                      })}
              </p>
            </Block>
          )}

          {ex && (
            <Block title={t(lang, 'why.params')}>
              <Table
                rows={ex.thresholds.map((i) => [
                  `${i.symbol}  ${i.label}`,
                  `${fmt(i.value)} ${i.unit}`,
                ])}
              />
            </Block>
          )}
        </div>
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
