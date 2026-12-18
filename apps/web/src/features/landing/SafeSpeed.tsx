import {
  ALERT_PARAMS,
  alertParams,
  kmhToMps,
  mpsToKmh,
  safeSpeedMps,
  stoppingDistanceM,
} from '@kk/core/alert';
import { lazy, useMemo, useState } from 'react';
import { Badge } from '../../components/Badge';
import { LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { Slider } from '../../components/Slider';
import { cn } from '../../lib/cn';
import { FOG_LABEL_EN, fogCategoryOf } from '../../lib/fog';
import { formatInt } from '../../lib/format';
import { usePrefersReducedMotion } from '../../lib/hooks';
import { SceneFallback } from './SceneFallback';
import { SceneSlot } from './SceneBoundary';
import { useLite } from './scene/useLite';

const SafeSpeedStage = lazy(() => import('./scene/SafeSpeedScene'));

/** The fog-time speed cap drawn as a reference line (the brief's 75 km/h line). */
export const FOG_LIMIT_KMH = 75;
const MIN_VIS = 10;
const MAX_VIS = 300;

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
  const lite = useLite();
  const reduce = usePrefersReducedMotion();
  const r = readSafeSpeed(vis);
  const cat = fogCategoryOf(vis);
  const overLimit = r.limitTotalM > vis;
  const input = useMemo(
    () => ({
      visibilityM: vis,
      reactionS: p.reactionTimeS,
      decelMps2: p.decelSafeSpeedMps2,
      safeKmh: r.safeKmh,
      limitKmh: FOG_LIMIT_KMH,
    }),
    [vis, p.reactionTimeS, p.decelSafeSpeedMps2, r.safeKmh],
  );

  return (
    <Section
      id="safe-speed"
      index={3}
      label="Safe speed in fog"
      tint="teal"
      labelledBy="safe-title"
    >
      <Reveal>
        <SectionTitle id="safe-title">
          Drive only as fast as you can{' '}
          <span className="text-ink-400">stop within what you see.</span>
        </SectionTitle>
      </Reveal>
      <div className="mt-12 grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Reveal className="h-full">
          <div className="glass flex h-full flex-col rounded-[22px] p-6 sm:p-8">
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
              fillColor="var(--color-teal-500)"
            />
            <p className="label-caps mt-1 text-ink-400" data-testid="fog-category">
              {FOG_LABEL_EN[cat]} (IMD category)
            </p>
            <div className="mt-6 border-t border-ink-400/20 pt-6">
              <p className="label-caps text-ink-600">Safe speed</p>
              <p className="mt-2 flex items-baseline gap-3">
                <span
                  className="display-tight tabular text-[clamp(4.5rem,10vw,7.5rem)] text-ink-900"
                  data-testid="safe-speed-value"
                  aria-live="polite"
                >
                  {formatInt(r.safeKmh)}
                </span>
                <span className="text-[22px] text-ink-600">km/h</span>
              </p>
              <p className="mt-2 text-[15px] text-ink-600">
                Needs <span className="tabular font-medium text-ink-900">{formatInt(vis)} m</span>{' '}
                to stop: all of what you can see.
              </p>
            </div>
            <p
              className={cn(
                'mt-6 rounded-[12px] border p-4 text-[16px] leading-snug',
                overLimit
                  ? 'border-critical/40 bg-critical/10 text-ink-900'
                  : 'border-white/70 bg-white/50 text-ink-800',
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
            <p className="mt-auto pt-5 text-[13px] leading-relaxed text-ink-400">
              <span className="font-mono">
                v = b(&minus;t&#7523; + &radic;(t&#7523;&sup2; + 2V/b))
              </span>{' '}
              with t&#7523; = {p.reactionTimeS} s, b = {p.decelSafeSpeedMps2} m/s&sup2;. Reaction
              time from{' '}
              {ALERT_PARAMS.reactionTimeS.provenance.ref.split('(')[0]?.trim().replace(/\.$/, '')}{' '}
              (2000); the deceleration is an engineering choice between comfortable and emergency
              braking.{' '}
              <Badge kind="DEMO" className="ml-1">
                Live calculation
              </Badge>
            </p>
          </div>
        </Reveal>
        <Reveal delay={0.08} className="h-full">
          <div className="glass glass-glow relative h-full min-h-[360px] overflow-hidden rounded-[22px] p-2">
            <div className="relative h-full min-h-[340px] overflow-hidden rounded-[16px] bg-[#c9d8ee]">
              <SceneSlot text="3D road unavailable. The numbers on the left are the same.">
                <SafeSpeedStage
                  className="absolute inset-0"
                  input={input}
                  lite={lite}
                  frozen={reduce}
                  fallback={
                    <SceneFallback text="3D road needs WebGL. The numbers on the left are the same." />
                  }
                />
              </SceneSlot>
              <p className="glass pointer-events-none absolute left-3 top-3 rounded-full px-3 py-1 text-[12px] font-medium text-ink-800">
                Green: safe speed · Grey and red: {FOG_LIMIT_KMH} km/h · light = reaction, dark =
                braking
              </p>
            </div>
          </div>
        </Reveal>
      </div>
      <Reveal className="mt-10">
        <LinkArrow to="/drive">See your safe speed in Drive mode</LinkArrow>
      </Reveal>
    </Section>
  );
}
