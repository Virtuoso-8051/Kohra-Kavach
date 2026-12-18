import {
  ALERT_PARAMS,
  alertParams,
  kmhToMps,
  mpsToKmh,
  safeSpeedMps,
  stoppingDistanceM,
} from '@kk/core/alert';
import { useMemo, useState } from 'react';
import { Badge } from '../../components/Badge';
import { LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { Slider } from '../../components/Slider';
import { cn } from '../../lib/cn';
import { FOG_LABEL_EN, fogCategoryOf } from '../../lib/fog';
import { formatInt } from '../../lib/format';

/** The fog-time speed cap drawn as a reference line (the brief's 75 km/h line). */
export const FOG_LIMIT_KMH = 75;
const MIN_VIS = 10;
const MAX_VIS = 300;
/** Scale of the stopping-distance bars (m): stopping from 120 km/h takes about 190 m. */
const SCALE_M = 300;

interface Reading {
  safeKmh: number;
  limitReactionM: number;
  limitBrakeM: number;
  limitTotalM: number;
  limitImpactKmh: number;
}

/** Everything the section shows, from the same physics the Drive screen uses. */
export function readSafeSpeed(visibilityM: number): Reading {
  const p = alertParams();
  const safeKmh = mpsToKmh(safeSpeedMps(visibilityM, p.reactionTimeS, p.decelSafeSpeedMps2));
  const v = kmhToMps(FOG_LIMIT_KMH);
  const limitReactionM = v * p.reactionTimeS;
  const limitTotalM = stoppingDistanceM(v, p.reactionTimeS, p.decelSafeSpeedMps2);
  const limitBrakeM = limitTotalM - limitReactionM;
  // Speed left when the driver reaches the end of the visible distance.
  const room = visibilityM - limitReactionM;
  const impact2 = room <= 0 ? v * v : v * v - 2 * p.decelSafeSpeedMps2 * room;
  return {
    safeKmh,
    limitReactionM,
    limitBrakeM,
    limitTotalM,
    limitImpactKmh: mpsToKmh(Math.sqrt(Math.max(0, impact2))),
  };
}

export function SafeSpeed() {
  const [vis, setVis] = useState(60);
  const p = useMemo(() => alertParams(), []);
  const r = readSafeSpeed(vis);
  const cat = fogCategoryOf(vis);
  const overLimit = r.limitTotalM > vis;
  const pct = (m: number) => `${Math.min(100, (m / SCALE_M) * 100)}%`;
  const safeTotal = vis; // by definition the safe speed stops exactly within what you can see

  return (
    <Section
      id="safe-speed"
      index={3}
      label="Safe speed in fog"
      tone="haze"
      labelledBy="safe-title"
    >
      <Reveal>
        <SectionTitle id="safe-title">
          Drive only as fast as you can{' '}
          <span className="text-ink-400">stop within what you see.</span>
        </SectionTitle>
      </Reveal>
      <div className="mt-14 grid gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <Reveal>
          <div className="rounded-[6px] border border-mist-200 bg-white p-6 shadow-[var(--shadow-card)] sm:p-8">
            <Slider
              label="Visibility"
              unit="m"
              value={vis}
              min={MIN_VIS}
              max={MAX_VIS}
              step={5}
              onChange={setVis}
              valueText={`${vis} metres, ${FOG_LABEL_EN[cat]}`}
              testId="visibility-slider"
            />
            <p className="label-caps mt-1 text-ink-400" data-testid="fog-category">
              {FOG_LABEL_EN[cat]} (IMD category)
            </p>
            <div className="mt-8 border-t border-mist-200 pt-6">
              <p className="label-caps text-ink-600">Safe speed</p>
              <p className="mt-2 flex items-baseline gap-3">
                <span
                  className="display-tight tabular text-[clamp(4.5rem,11vw,8rem)] text-ink-900"
                  data-testid="safe-speed-value"
                  aria-live="polite"
                >
                  {formatInt(r.safeKmh)}
                </span>
                <span className="text-[22px] text-ink-600">km/h</span>
              </p>
              <p className="mt-2 text-[15px] text-ink-600">
                Needs{' '}
                <span className="tabular font-medium text-ink-900">{formatInt(safeTotal)} m</span>{' '}
                to stop: all of what you can see.
              </p>
            </div>
          </div>
        </Reveal>
        <Reveal delay={0.08}>
          <div className="rounded-[6px] border border-mist-200 bg-white p-6 shadow-[var(--shadow-card)] sm:p-8">
            <p className="label-caps text-ink-600">Stopping distance, drawn to scale</p>
            <div className="relative mt-10" aria-hidden>
              <Bar
                label={`At the safe speed (${formatInt(r.safeKmh)} km/h)`}
                segments={[
                  { w: pct(kmhToMps(r.safeKmh) * p.reactionTimeS), cls: 'bg-safe/60' },
                  { w: pct(vis - kmhToMps(r.safeKmh) * p.reactionTimeS), cls: 'bg-safe' },
                ]}
              />
              <div className="h-4" />
              <Bar
                label={`At ${FOG_LIMIT_KMH} km/h`}
                segments={[
                  { w: pct(r.limitReactionM), cls: overLimit ? 'bg-critical/60' : 'bg-ink-400/60' },
                  { w: pct(r.limitBrakeM), cls: overLimit ? 'bg-critical' : 'bg-ink-600' },
                ]}
              />
              {/* Visibility marker */}
              <div
                className="pointer-events-none absolute inset-y-0 w-0"
                style={{ left: `${(vis / SCALE_M) * 100}%` }}
              >
                <div className="absolute -top-3 bottom-0 w-px bg-ink-900" />
                <span className="label-caps absolute -top-8 -translate-x-1/2 whitespace-nowrap rounded-[2px] bg-ink-900 px-1.5 py-1 text-white">
                  You see {vis} m
                </span>
              </div>
            </div>
            <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-ink-600">
              <Legend cls="bg-ink-400/60" text="reaction distance (lighter)" />
              <Legend cls="bg-ink-600" text="braking distance (darker)" />
            </div>
            <p
              className={cn(
                'mt-6 rounded-[4px] border p-4 text-[16px] leading-snug',
                overLimit
                  ? 'border-critical/40 bg-critical/5 text-ink-900'
                  : 'border-mist-200 bg-mist-50 text-ink-800',
              )}
              data-testid="limit-verdict"
              data-over={overLimit}
            >
              {overLimit ? (
                <>
                  At the <strong>{FOG_LIMIT_KMH} km/h</strong> fog limit you need{' '}
                  <strong>{formatInt(r.limitTotalM)} m</strong> to stop but see only{' '}
                  <strong>{formatInt(vis)} m</strong>: you would still be doing{' '}
                  <strong className="text-critical-strong">
                    {formatInt(r.limitImpactKmh)} km/h
                  </strong>{' '}
                  when the queue appears.
                </>
              ) : (
                <>
                  At <strong>{FOG_LIMIT_KMH} km/h</strong> you need{' '}
                  <strong>{formatInt(r.limitTotalM)} m</strong> to stop and can see{' '}
                  <strong>{formatInt(vis)} m</strong>: you would stop with{' '}
                  {formatInt(vis - r.limitTotalM)} m to spare.
                </>
              )}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-mist-200 pt-5">
              <p className="text-[13px] leading-relaxed text-ink-400">
                <span className="font-mono">
                  v = b(&minus;t&#7523; + &radic;(t&#7523;&sup2; + 2V/b))
                </span>{' '}
                with t&#7523; = {p.reactionTimeS} s, b = {p.decelSafeSpeedMps2} m/s&sup2;. Reaction
                time from{' '}
                {ALERT_PARAMS.reactionTimeS.provenance.ref.split('(')[0]?.trim().replace(/\.$/, '')}{' '}
                (2000); the deceleration is an engineering choice between comfortable and emergency
                braking.
              </p>
              <Badge kind="DEMO">Live calculation</Badge>
            </div>
          </div>
        </Reveal>
      </div>
      <Reveal className="mt-12">
        <LinkArrow to="/drive">See your safe speed in Drive mode</LinkArrow>
      </Reveal>
    </Section>
  );
}

function Bar({
  label,
  segments,
}: {
  label: string;
  segments: ReadonlyArray<{ w: string; cls: string }>;
}) {
  return (
    <div className="pt-6">
      <p className="mb-1.5 text-[13px] text-ink-600">{label}</p>
      <div className="flex h-7 w-full overflow-hidden rounded-[2px] bg-mist-100">
        {segments.map((s, i) => (
          <div
            key={i}
            className={cn('h-full transition-[width] duration-300 ease-out', s.cls)}
            style={{ width: s.w }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-ink-400">
        <span>0 m</span>
        <span>{SCALE_M} m</span>
      </div>
    </div>
  );
}

function Legend({ cls, text }: { cls: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={cn('size-3 rounded-[2px]', cls)} />
      {text}
    </span>
  );
}
