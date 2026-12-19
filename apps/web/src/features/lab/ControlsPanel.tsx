/**
 * The Fog Lab control deck: fog presets, the five sliders and the traffic draw. One instance is
 * rendered; the page places it beside the stage on wide screens and in a bottom sheet on phones.
 */
import { mpsToKmh } from '@kk/core/alert';
import { SIM_PARAMS } from '@kk/core/sim';
import { Dices, RotateCcw, X } from 'lucide-react';
import { fogCategoryOf, FOG_LABEL_EN } from '../../lib/fog';
import { cn } from '../../lib/cn';
import { extinctionPerM } from './koschmieder';
import { DEFAULT_SETTINGS, FOG_PRESETS, SETTING_LIMITS, type LabSettings } from './protocol';
import { LabSlider, Segmented } from './ui';
import { explain } from './why';

const round1 = (x: number): number => Math.round(x * 10) / 10;

export function ControlsPanel({
  settings,
  onChange,
  onOpenParams,
  onClose,
  className,
}: {
  settings: LabSettings;
  onChange(next: LabSettings): void;
  onOpenParams(): void;
  /** Close button of the phone bottom sheet. */
  onClose?: () => void;
  className?: string;
}) {
  const set = <K extends keyof LabSettings>(k: K, v: LabSettings[K]) =>
    onChange({ ...settings, [k]: v });
  const lim = SETTING_LIMITS;
  const category = FOG_LABEL_EN[fogCategoryOf(settings.visibilityM)];
  const facts = explain(settings);
  const speedKmh = Math.round(mpsToKmh(facts.fogSpeedMps));
  const safeKmh = Math.round(mpsToKmh(facts.safeSpeedMps));
  const calibrated = SIM_PARAMS.fogSpeedFactor.value;
  const heavyKmh = Math.round(mpsToKmh(SIM_PARAMS.truckDesiredSpeedMps.value));
  const isCalibrated = Math.abs(settings.fogSpeedFactor - calibrated) < 1e-9;
  const preset = FOG_PRESETS.find((p) => p.visibilityM === settings.visibilityM)?.id ?? null;
  const adoptionPct = Math.round(settings.adoption * 100);
  return (
    <section
      aria-label="Simulation controls"
      data-testid="controls"
      className={cn('glass rounded-[20px] p-4 sm:p-5', className)}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="label-caps text-ink-600">Set the scene</h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_SETTINGS)}
            data-testid="reset-settings"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-semibold text-ink-600 hover:bg-white/70 hover:text-ink-900"
          >
            <RotateCcw className="size-3.5" aria-hidden />
            Reset
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close controls"
              data-testid="close-controls"
              className="btn3d btn3d-glass lab-round inline-flex size-10 items-center justify-center md:hidden"
            >
              <X className="size-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <Segmented
        label="Fog presets"
        className="mt-3 flex w-full [&>button]:flex-1 [&>button]:px-2"
        value={preset}
        onChange={(id) => {
          const p = FOG_PRESETS.find((x) => x.id === id);
          if (p) set('visibilityM', p.visibilityM);
        }}
        options={FOG_PRESETS.map((p) => ({
          id: p.id,
          testId: `preset-${p.id}`,
          label: (
            <span className="flex flex-col items-center leading-tight">
              <span>{p.label}</span>
              <span className="tabular text-[11.5px] font-medium opacity-80">
                {p.visibilityM} m
              </span>
            </span>
          ),
        }))}
      />

      <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-1">
        <div>
          <LabSlider
            label="Visibility"
            hint={<span data-testid="fog-readout">{category}</span>}
            testId="slider-visibility"
            value={settings.visibilityM}
            {...lim.visibilityM}
            bubble={`${settings.visibilityM} m`}
            valueText={`${settings.visibilityM} metres, ${category}`}
            minLabel={`${lim.visibilityM.min} m`}
            maxLabel={`${lim.visibilityM.max} m`}
            onChange={(v) => set('visibilityM', v)}
          />
          <p className="mt-0.5 text-[11.5px] text-ink-600">
            Koschmieder extinction{' '}
            <span className="tabular">{extinctionPerM(settings.visibilityM).toFixed(3)}</span> per
            metre.
          </p>
        </div>

        <div>
          <LabSlider
            label="How fast drivers go in fog"
            hint={
              <span data-testid="speed-readout">
                {facts.atClearSpeed
                  ? 'clear-weather speed'
                  : `${round1(settings.fogSpeedFactor)}× the safe ${safeKmh} km/h`}
              </span>
            }
            testId="slider-speed"
            value={settings.fogSpeedFactor}
            {...lim.fogSpeedFactor}
            bubble={`${speedKmh} km/h`}
            valueText={`${speedKmh} kilometres per hour, ${round1(settings.fogSpeedFactor)} times the safe speed`}
            minLabel="careful"
            maxLabel="reckless"
            onChange={(v) => set('fogSpeedFactor', round1(v))}
          />
          <p className="mt-0.5 text-[11.5px] text-ink-600">
            {isCalibrated ? (
              <>
                Calibrated to measured fog driving ({calibrated}×). Cars; trucks and buses stay
                under {heavyKmh} km/h.
              </>
            ) : (
              <button
                type="button"
                data-testid="speed-calibrated"
                onClick={() => set('fogSpeedFactor', calibrated)}
                className="font-semibold text-brand-600 underline decoration-brand-500/50 underline-offset-2"
              >
                What-if setting. Back to the calibrated {calibrated}×
              </button>
            )}
          </p>
        </div>

        <LabSlider
          label="Traffic"
          hint={`about ${Math.round(facts.spacingM)} m apart`}
          testId="slider-density"
          value={settings.densityVehPerKmPerLane}
          {...lim.densityVehPerKmPerLane}
          bubble={`${settings.densityVehPerKmPerLane} per km`}
          valueText={`${settings.densityVehPerKmPerLane} vehicles per kilometre per lane`}
          minLabel="light"
          maxLabel="heavy"
          onChange={(v) => set('densityVehPerKmPerLane', v)}
        />

        <LabSlider
          label="Vehicles running Kavach"
          hint="right-hand side"
          tone="teal"
          testId="slider-adoption"
          value={adoptionPct}
          {...lim.adoption}
          bubble={`${adoptionPct}%`}
          valueText={`${adoptionPct} percent of vehicles`}
          minLabel="none"
          maxLabel="everyone"
          onChange={(v) => set('adoption', v / 100)}
        />

        <LabSlider
          label="Warning delay"
          hint="phone + network + voice"
          tone="teal"
          testId="slider-latency"
          value={settings.alertLatencyS}
          {...lim.alertLatencyS}
          bubble={`${settings.alertLatencyS.toFixed(1)} s`}
          valueText={`${settings.alertLatencyS.toFixed(1)} seconds`}
          minLabel={`${lim.alertLatencyS.min} s`}
          maxLabel={`${lim.alertLatencyS.max} s`}
          onChange={(v) => set('alertLatencyS', round1(v))}
        />

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="lab-seed" className="text-[13.5px] font-semibold text-ink-900">
              Traffic draw
            </label>
            <span className="text-[12.5px] text-ink-600">same on both sides</span>
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              data-testid="new-seed"
              onClick={() => set('seed', Math.floor(Math.random() * 10000))}
              className="btn3d btn3d-glass inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full px-4 text-[14px] font-semibold text-ink-900"
            >
              <Dices className="size-4" aria-hidden />
              Shuffle traffic
            </button>
            <input
              id="lab-seed"
              data-testid="seed-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={999999}
              value={settings.seed}
              aria-label="Random seed of the traffic draw"
              onChange={(e) => {
                const n = Math.floor(Number(e.currentTarget.value));
                if (Number.isFinite(n) && n >= 0 && n <= 999999) set('seed', n);
              }}
              className="tabular min-h-11 w-24 min-w-0 rounded-full border border-ink-900/15 bg-white/75 px-4 text-center text-[14px] text-ink-900 shadow-[0_1px_2px_rgb(40_70_130/0.2)_inset]"
            />
          </div>
        </div>
      </div>

      <p className="mt-3 border-t border-ink-900/10 pt-2.5 text-[12px] leading-snug text-ink-600">
        Both sides get the same vehicles and drivers; only Kavach differs. Every number is{' '}
        <strong className="font-semibold text-ink-900">SIMULATED</strong>.{' '}
        <button
          type="button"
          data-testid="open-params"
          onClick={onOpenParams}
          className="font-semibold text-ink-900 underline decoration-brand-500 underline-offset-4 hover:text-brand-600"
        >
          Parameters &amp; sources
        </button>
      </p>
    </section>
  );
}
