import { Play, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { cn } from '../../lib/cn';
import type { WakeLockState } from '../../lib/hooks';
import { t, type Lang } from '../../lib/i18n';
import { allGreen } from '../../live/preflight';
import { selectCorridor, useLiveStore } from '../../live/session';
import { useSensorStore } from '../../live/sensorHub';
import { useLiveSettings, type LiveSettings } from '../../live/settings';
import { PreflightList, usePreflightRows } from '../live/PreflightPanel';
import { Sheet } from './Sheet';
import type { VoiceStatus } from '../../lib/audio/AudioQueue';

function Choice<T extends string>({
  legend,
  value,
  options,
  onChange,
  name,
}: {
  legend: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
  name: string;
}) {
  return (
    <fieldset className="mb-3">
      <legend className="mb-1 text-[14px] font-semibold uppercase tracking-wide text-d-muted">
        {legend}
      </legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              'inline-flex min-h-12 cursor-pointer items-center rounded-[4px] border px-3 text-[16px] font-medium has-[:focus-visible]:outline-2',
              value === o.value
                ? 'border-d-text bg-d-btn-bg text-d-btn-fg'
                : 'border-d-border bg-d-surface',
            )}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
              data-testid={`${name}-${o.value}`}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const MODE_HINT: Record<LiveSettings['mode'], string> = {
  FIELD: 'Demo thresholds for filming at 20–30 km/h. Every message is marked demo.',
  WALKING: 'Walking-pace thresholds for a rehearsal on foot. Marked demo.',
  NORMAL: 'Real thresholds (hard braking from 29 km/h, stops after highway speed).',
};

/** Live session setup + pre-flight checklist; Start when all green (or anyway, with a warning). */
export function LiveSheet({
  lang,
  voice,
  wake,
  onStart,
  onClose,
}: {
  lang: Lang;
  voice: VoiceStatus;
  wake: WakeLockState;
  onStart: () => void;
  onClose: () => void;
}) {
  const settings = useLiveSettings();
  const index = useLiveStore((s) => s.index);
  const corridor = useLiveStore((s) => s.corridor);
  const corridorError = useLiveStore((s) => s.corridorError ?? s.indexError);
  const error = useLiveStore((s) => s.error);
  const phase = useLiveStore((s) => s.phase);
  const hasFix = useSensorStore((s) => s.gps.last !== null);
  const rows = usePreflightRows(voice, wake);
  const green = allGreen(rows);
  const notGreen = rows.filter((r) => r.state !== 'ok').length;

  // Load (or auto-pick) the corridor when the choice changes or the first fix arrives.
  useEffect(() => {
    if (index) void selectCorridor({ corridor: settings.corridor });
  }, [index, settings.corridor, hasFix]);

  const cwOptions = useMemo(
    () => [
      { value: 'auto', label: 'Automatic' },
      ...(corridor?.carriageways.map((c) => ({ value: c.id, label: c.towards })) ?? []),
    ],
    [corridor],
  );
  useEffect(() => {
    if (
      corridor &&
      settings.cw !== 'auto' &&
      !corridor.carriageways.some((c) => c.id === settings.cw)
    )
      settings.set({ cw: 'auto' });
  }, [corridor, settings]);

  const starting = phase === 'starting';
  return (
    <Sheet
      title={t(lang, 'drive.prepareLive')}
      onClose={onClose}
      testId="live-sheet"
      footer={
        <div className="flex flex-col gap-2">
          {!green && (
            <p
              className="flex items-start gap-2 text-[14px] text-d-warning"
              data-testid="preflight-warning"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {notGreen} check{notGreen === 1 ? '' : 's'} not green. You can start anyway; the drive
              is still recorded.
            </p>
          )}
          {error && <p className="text-[14px] text-d-critical">{error}</p>}
          <button
            type="button"
            onClick={onStart}
            disabled={starting || !corridor}
            data-testid="live-start"
            data-green={green}
            className={cn(
              'inline-flex min-h-[64px] items-center justify-center gap-3 rounded-[4px] text-[22px] font-semibold disabled:opacity-50',
              green ? 'bg-d-btn-bg text-d-btn-fg' : 'border-2 border-d-warning bg-d-surface',
            )}
          >
            <Play className="size-6 fill-current" aria-hidden />
            {green ? t(lang, 'drive.startLive') : `${t(lang, 'drive.startLive')} anyway`}
          </button>
        </div>
      }
    >
      <Choice
        legend="Road"
        name="corridor"
        value={settings.corridor}
        onChange={(v) => settings.set({ corridor: v, cw: 'auto' })}
        options={[
          {
            value: 'auto',
            label: `Nearest${corridor && settings.corridor === 'auto' ? ` (${corridor.name})` : ''}`,
          },
          ...(index ?? []).map((e) => ({ value: e.id, label: e.name })),
        ]}
      />
      {corridorError && <p className="mb-3 text-[14px] text-d-critical">{corridorError}</p>}
      <Choice
        legend="Direction"
        name="cw"
        value={settings.cw}
        onChange={(v) => settings.set({ cw: v })}
        options={cwOptions}
      />
      <Choice
        legend="Mode"
        name="mode"
        value={settings.mode}
        onChange={(v) => settings.set({ mode: v })}
        options={[
          { value: 'FIELD', label: `Field (${t(lang, 'drive.demoThresholds')})` },
          { value: 'WALKING', label: t(lang, 'drive.walkingTest') },
          { value: 'NORMAL', label: 'Normal' },
        ]}
      />
      <p className="-mt-2 mb-3 text-[13px] text-d-muted">{MODE_HINT[settings.mode]}</p>
      <Choice
        legend="This phone is the"
        name="role"
        value={settings.role}
        onChange={(v) => settings.set({ role: v })}
        options={[
          { value: 'LEAD', label: 'Lead (stops)' },
          { value: 'FOLLOWER', label: 'Follower (warned)' },
        ]}
      />
      <h3 className="mt-2 text-[14px] font-semibold uppercase tracking-wide text-d-muted">
        Pre-flight check
      </h3>
      <PreflightList rows={rows} />
    </Sheet>
  );
}
