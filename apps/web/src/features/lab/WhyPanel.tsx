/**
 * "Why this happens": the stopping distance at the drivers' fog speed against what they can see,
 * drawn to scale, plus how this run turned out and the AWS Monte Carlo average for the same setting.
 */
import { mpsToKmh } from '@kk/core/alert';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { McAverage, McGrid, RunOutcome, WhyFacts } from './why';
import { whyText } from './why';

function Bar({
  label,
  metres,
  scaleM,
  children,
  testId,
}: {
  label: string;
  metres: number;
  scaleM: number;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)_52px] items-center gap-2 text-[12.5px]">
      <span className="font-semibold text-ink-800">{label}</span>
      <div className="h-4 overflow-hidden rounded-full bg-ink-900/[0.07] shadow-[0_1px_2px_rgb(40_70_130/0.2)_inset]">
        <div
          className="flex h-full overflow-hidden rounded-full transition-[width] duration-300"
          style={{ width: `${Math.min(100, (metres / scaleM) * 100)}%` }}
        >
          {children}
        </div>
      </div>
      <span className="tabular text-right font-semibold text-ink-900" data-testid={testId}>
        {Math.round(metres)} m
      </span>
    </div>
  );
}

export function WhyPanel({
  facts,
  outcome,
  mc,
  mcGrid,
  onOpenMonteCarlo,
  className,
}: {
  facts: WhyFacts;
  /** Final counts of the run on screen, or null while it is being computed. */
  outcome: RunOutcome | null;
  /** AWS Monte Carlo average for exactly this setting, or null when it is not a grid point. */
  mc: McAverage | null;
  /** What the AWS experiment covered, or null while its result is loading. */
  mcGrid: McGrid | null;
  onOpenMonteCarlo(): void;
  className?: string;
}) {
  const text = whyText(facts, outcome);
  const scale = Math.max(facts.stoppingDistanceM, facts.visibilityM) * 1.04;
  const danger = text.tone === 'danger';
  const Icon = danger ? TriangleAlert : CircleCheck;
  return (
    <section
      aria-label="Why this happens"
      data-testid="why"
      data-tone={text.tone}
      className={cn('glass rounded-[20px] p-4 sm:px-5', className)}
    >
      <div className="grid gap-x-8 gap-y-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <h2 className="label-caps flex items-center gap-2 text-ink-600">
            <Icon
              className={cn('size-4', danger ? 'text-critical-strong' : 'text-safe-strong')}
              aria-hidden
            />
            Why this happens
          </h2>
          <p
            className="mt-1.5 text-[17px] font-semibold leading-snug text-ink-900 sm:text-[19px]"
            data-testid="why-headline"
          >
            {text.headline}
          </p>
          <p
            className={cn(
              'mt-1 text-[14px] font-medium leading-snug',
              danger ? 'text-critical-strong' : 'text-safe-strong',
            )}
            data-testid="why-verdict"
          >
            {text.verdict}
          </p>
          <div className="mt-2.5 flex flex-col gap-1.5">
            <Bar
              label="Needs to stop"
              metres={facts.stoppingDistanceM}
              scaleM={scale}
              testId="why-stop"
            >
              <div
                className="h-full bg-[#f5b93a]"
                style={{ width: `${(facts.reactionDistanceM / facts.stoppingDistanceM) * 100}%` }}
                title={`Reacting: ${Math.round(facts.reactionDistanceM)} m`}
              />
              <div
                className={cn('h-full flex-1', danger ? 'bg-critical' : 'bg-safe')}
                title={`Braking: ${Math.round(facts.brakingDistanceM)} m`}
              />
            </Bar>
            <Bar label="Can see" metres={facts.visibilityM} scaleM={scale} testId="why-see">
              <div className="h-full flex-1 bg-gradient-to-r from-[#5aa7ff] to-[#0e76ff]" />
            </Bar>
          </div>
          <p className="mt-1.5 text-[11.5px] text-ink-600">
            <span className="mr-1 inline-block size-2 rounded-full bg-[#f5b93a]" aria-hidden />
            {Math.round(facts.reactionDistanceM)} m covered while reacting ({facts.reactionTimeS}{' '}
            s), then{' '}
            <span
              className={cn(
                'mx-1 inline-block size-2 rounded-full',
                danger ? 'bg-critical' : 'bg-safe',
              )}
              aria-hidden
            />
            {Math.round(facts.brakingDistanceM)} m of full braking at {facts.decelMps2} m/s². Car at{' '}
            {Math.round(mpsToKmh(facts.fogSpeedMps))} km/h; values from the parameter registry.
          </p>
        </div>

        <div className="min-w-0 text-[13.5px] leading-snug text-ink-800 lg:border-l lg:border-ink-900/10 lg:pl-8">
          <p data-testid="why-spacing">{text.spacing}</p>
          {text.outcome && (
            <p className="mt-2 font-semibold text-ink-900" data-testid="why-outcome">
              {text.outcome}
            </p>
          )}
          <div
            className="mt-2.5 rounded-[14px] bg-white/60 px-3 py-2 text-[13px] shadow-[0_0_0_1px_rgb(150_170_205/0.35)]"
            data-testid="why-mc"
            data-grid={mc ? 'yes' : 'no'}
          >
            {mc ? (
              <>
                <span className="font-semibold text-ink-900">
                  Average of {mc.runsPerConfig} AWS runs at this setting:
                </span>{' '}
                <span className="tabular font-semibold text-critical-strong">
                  {mc.without.toFixed(1)}
                </span>{' '}
                collisions without Kavach
                {mc.withKavach !== null && (
                  <>
                    ,{' '}
                    <span className="tabular font-semibold text-[#0f766e]">
                      {mc.withKavach.toFixed(1)}
                    </span>{' '}
                    with
                  </>
                )}
                .{' '}
              </>
            ) : mcGrid ? (
              <>
                No AWS average for this what-if setting (the{' '}
                {mcGrid.totalRuns.toLocaleString('en-IN')}-run experiment covers{' '}
                {mcGrid.visibilities.join(', ')} m at {mcGrid.densities.join(', ')} vehicles per km,
                calibrated speed and warning delay).{' '}
              </>
            ) : (
              <>Loading the AWS Monte Carlo result. </>
            )}
            <button
              type="button"
              onClick={onOpenMonteCarlo}
              data-testid="why-open-mc"
              className="font-semibold text-ink-900 underline decoration-brand-500 underline-offset-4 hover:text-brand-600"
            >
              See the Monte Carlo
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
