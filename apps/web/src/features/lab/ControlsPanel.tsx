import { Dices } from 'lucide-react';
import { Slider } from '../../components/Slider';
import { fogCategoryOf, FOG_LABEL_EN } from '../../lib/fog';
import { extinctionPerM } from './koschmieder';
import { DEFAULT_SETTINGS, SETTING_LIMITS, type LabSettings } from './protocol';

export function ControlsPanel({
  settings,
  onChange,
  onOpenParams,
}: {
  settings: LabSettings;
  onChange(next: LabSettings): void;
  onOpenParams(): void;
}) {
  const set = <K extends keyof LabSettings>(k: K, v: LabSettings[K]) =>
    onChange({ ...settings, [k]: v });
  const lim = SETTING_LIMITS;
  const category = FOG_LABEL_EN[fogCategoryOf(settings.visibilityM)];
  return (
    <section
      aria-label="Simulation controls"
      data-testid="controls"
      className="rounded-[6px] border border-mist-200 bg-white p-4 shadow-card sm:p-5"
    >
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2 xl:grid-cols-5">
        <div>
          <Slider
            label="Visibility"
            unit="m"
            testId="slider-visibility"
            value={settings.visibilityM}
            {...lim.visibilityM}
            onChange={(v) => set('visibilityM', v)}
            valueText={`${settings.visibilityM} metres`}
          />
          <p className="mt-1.5 text-[13px] text-ink-600" data-testid="fog-readout">
            {category}. Koschmieder extinction{' '}
            <span className="tabular">{extinctionPerM(settings.visibilityM).toFixed(3)}</span> per
            m.
          </p>
        </div>
        <Slider
          label="Traffic density"
          unit="veh/km/lane"
          testId="slider-density"
          value={settings.densityVehPerKmPerLane}
          {...lim.densityVehPerKmPerLane}
          onChange={(v) => set('densityVehPerKmPerLane', v)}
        />
        <Slider
          label="Kavach adoption (right)"
          unit="%"
          testId="slider-adoption"
          fillColor="var(--color-brand-500)"
          value={Math.round(settings.adoption * 100)}
          {...lim.adoption}
          onChange={(v) => set('adoption', v / 100)}
        />
        <Slider
          label="Alert latency"
          unit="s"
          testId="slider-latency"
          value={settings.alertLatencyS}
          {...lim.alertLatencyS}
          onChange={(v) => set('alertLatencyS', Math.round(v * 10) / 10)}
        />
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <label htmlFor="lab-seed" className="label-caps text-ink-600">
              Random seed
            </label>
          </div>
          <div className="mt-2 flex gap-2">
            <input
              id="lab-seed"
              data-testid="seed-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={999999}
              value={settings.seed}
              onChange={(e) => {
                const n = Math.floor(Number(e.currentTarget.value));
                if (Number.isFinite(n) && n >= 0 && n <= 999999) set('seed', n);
              }}
              className="tabular min-h-11 w-full min-w-0 rounded-[2px] border border-mist-300 bg-white px-3 text-[15px] text-ink-900"
            />
            <button
              type="button"
              data-testid="new-seed"
              onClick={() => set('seed', Math.floor(Math.random() * 10000))}
              className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[2px] border border-ink-900 bg-white px-3 text-[14px] font-medium text-ink-900 hover:bg-mist-100"
            >
              <Dices className="size-4" aria-hidden />
              New seed
            </button>
          </div>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-mist-200 pt-3 text-[13px] text-ink-600">
        <p>
          Both sides use the same seed, traffic and drivers. Only the adoption differs. Every number
          is <strong className="font-semibold text-ink-900">SIMULATED</strong>, from a model whose
          parameters and sources are public.
        </p>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => onChange(DEFAULT_SETTINGS)}
            data-testid="reset-settings"
            className="underline decoration-mist-300 underline-offset-4 hover:text-brand-600"
          >
            Reset to defaults
          </button>
          <button
            type="button"
            data-testid="open-params"
            onClick={onOpenParams}
            className="font-medium text-ink-900 underline decoration-brand-500 underline-offset-4 hover:text-brand-600"
          >
            Parameters &amp; Sources
          </button>
        </div>
      </div>
    </section>
  );
}
