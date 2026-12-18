import { CloudFog, Moon, Play, Square, Sun, SunMoon, Volume2, VolumeX, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LangToggle } from '../../components/LangToggle';
import { StatusChip } from '../../components/StatusChip';
import { getDemoScenario } from '../../demo/demoFeed';
import { bus } from '../../lib/events/bus';
import { FOG_LABEL_EN } from '../../lib/fog';
import { formatKm } from '../../lib/format';
import { useDocumentTitle, useOnline, useWakeLock } from '../../lib/hooks';
import { t, useLangStore, type MsgId } from '../../lib/i18n';
import { VOICE_CLIP } from '../../lib/audio/voiceLibrary';
import { HazardCard } from './HazardCard';
import { SpeedRing } from './SpeedRing';
import { WhySheet } from './WhySheet';
import {
  resetDriveStore,
  startDemoDrive,
  stopDemoDrive,
  useDriveStore,
  wireDriveStore,
} from './driveStore';
import { useDrivePalette } from './useDrivePalette';
import { useVoice } from './useVoice';

const PALETTE_ICON = { auto: SunMoon, day: Sun, night: Moon } as const;
const TOAST_MS = 4500;

/** Playback multiplier from ?speed= (tests and the demo video run the story faster). */
function useSpeedParam(): number {
  const [params] = useSearchParams();
  const raw = Number(params.get('speed'));
  return Number.isFinite(raw) && raw >= 0.25 && raw <= 60 ? raw : 1;
}

export function DrivePage() {
  useDocumentTitle('Drive · Kohra Kavach');
  const lang = useLangStore((s) => s.lang);
  const status = useDriveStore((s) => s.status);
  const frame = useDriveStore((s) => s.frame);
  const outcome = useDriveStore((s) => s.outcome);
  const online = useOnline();
  const speed = useSpeedParam();
  const running = status === 'running';
  const wake = useWakeLock(running);
  const voice = useVoice(running);
  const { mode, palette, cycle } = useDrivePalette(
    frame?.location ?? getDemoScenario().frames[0]!.location,
  );
  const [whyOpen, setWhyOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    wireDriveStore();
    return () => resetDriveStore();
  }, []);

  // Before the first frame (and while idle) show the demo's fog and safe speed at a standstill.
  const idle = useMemo(() => getDemoScenario().frames[0]!, []);
  const speedMps = frame?.speedMps ?? 0;
  const safeSpeedMps = frame?.safeSpeedMps ?? idle.safeSpeedMps;
  const visibilityM = frame?.visibilityM ?? idle.visibilityM;
  const fogCategory = frame?.fogCategory ?? idle.fogCategory;
  const level = status === 'running' && frame ? frame.alert.level : 'NONE';

  // Spoken-style announcement for assistive tech whenever the level or distance mark changes.
  useEffect(() => {
    if (!frame || status !== 'running') return;
    const a = frame.alert;
    const d =
      a.gapM !== null && a.gapM > 0
        ? `${a.gapM >= 995 ? `${(a.gapM / 1000).toFixed(1)} ${t(lang, 'drive.km')}` : `${Math.round(a.gapM / 10) * 10} ${t(lang, 'drive.m')}`}`
        : '';
    setAnnounce(t(lang, `announce.${a.level}` as MsgId, { d }));
    // Announce on level changes only (distance changes continuously), so `frame` is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, lang, status]);

  useEffect(() => {
    if (status !== 'running') setWhyOpen(false);
  }, [status]);

  const onStart = useCallback(() => {
    voice.unlock();
    startDemoDrive(speed);
  }, [voice, speed]);
  const onStop = useCallback(() => stopDemoDrive(), []);

  const onFogReport = useCallback(() => {
    const km = formatKm(frame?.chainageM ?? getDemoScenario().frames[0]!.chainageM);
    setToast(t(lang, 'drive.fogReported', { km }));
    voice.play([VOICE_CLIP.fogReported], 1);
    bus.emit({
      type: 'note',
      tMs: Date.now(),
      text: `dense fog reported at km ${km} (demo, not sent)`,
    });
  }, [frame, lang, voice]);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast]);

  const PaletteIcon = PALETTE_ICON[mode];
  const modeLabel = t(lang, `palette.${mode}` as MsgId);
  const VoiceIcon = voice.status === 'ready' ? Volume2 : VolumeX;
  const voiceText =
    voice.status === 'ready'
      ? t(lang, 'drive.voice.ready')
      : voice.status === 'locked'
        ? t(lang, 'drive.voice.locked')
        : voice.status === 'loading'
          ? '…'
          : t(lang, 'drive.voice.missing');

  return (
    <div
      data-palette={palette}
      lang={lang}
      data-testid="drive-root"
      data-status={status}
      className="drive-root fixed inset-0 z-30 bg-d-bg font-sans text-d-text"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      {level === 'CRITICAL' && (
        <div
          aria-hidden
          className="critical-edge pointer-events-none fixed inset-0 z-40 animate-edge-pulse"
          data-testid="critical-edge"
        />
      )}
      <div className="sr-only" role="status" aria-live="assertive" data-testid="announce">
        {announce}
      </div>

      {/* Top bar: exit, DEMO marker, display and language; status chips on their own line */}
      <header
        data-area="header"
        style={{ gridArea: 'header' }}
        className="flex flex-wrap items-center gap-2 px-3 pb-1 pt-3 landscape:flex-nowrap"
      >
        <Link
          to="/"
          aria-label={t(lang, 'drive.exit')}
          className="inline-flex size-12 shrink-0 items-center justify-center rounded-[4px] border border-d-border bg-d-surface"
        >
          <X className="size-6" aria-hidden />
        </Link>
        <StatusChip
          testId="demo-badge"
          label={t(lang, 'chip.demo')}
          value=""
          state="warn"
          className="font-bold uppercase tracking-wide"
        />
        <div className="flex-1 landscape:hidden" />
        <button
          type="button"
          onClick={cycle}
          data-testid="palette-toggle"
          aria-label={t(lang, 'palette.label', { mode: modeLabel })}
          className="inline-flex size-12 shrink-0 items-center justify-center rounded-[4px] border border-d-border bg-d-surface"
        >
          <PaletteIcon className="size-6" aria-hidden />
        </button>
        <LangToggle large className="shrink-0" />
        <div
          className="order-last flex w-full items-center gap-2 overflow-x-auto [scrollbar-width:none] landscape:order-none landscape:w-auto landscape:min-w-0 landscape:flex-1"
          role="list"
          aria-label="Status"
        >
          <StatusChip
            testId="chip-gps"
            label={t(lang, 'chip.gps')}
            value={t(lang, 'chip.simulated')}
            state="info"
          />
          <StatusChip
            testId="chip-motion"
            label={t(lang, 'chip.motion')}
            value={t(lang, 'chip.simulated')}
            state="info"
          />
          <StatusChip
            testId="chip-network"
            label={t(lang, 'chip.network')}
            value={online ? t(lang, 'chip.online') : t(lang, 'chip.offline')}
            state={online ? 'ok' : 'bad'}
          />
          <StatusChip
            testId="chip-fog"
            label={t(lang, 'chip.fog')}
            value={`${t(lang, `fog.${fogCategory}` as MsgId)} · ${Math.round(visibilityM)} ${t(lang, 'drive.m')}`}
            state={fogCategory === 'CLEAR' ? 'ok' : 'warn'}
          />
          {frame && frame.playbackRate > 1 && (
            <StatusChip
              testId="chip-timelapse"
              label=""
              value={t(lang, 'drive.timelapse', { n: frame.playbackRate })}
              state="info"
            />
          )}
          <StatusChip
            testId="voice-status"
            label=""
            icon={<VoiceIcon className="size-4" aria-hidden />}
            value={voiceText}
            state={voice.status === 'ready' ? 'ok' : 'idle'}
          />
          {wake === 'held' && (
            <StatusChip
              testId="wake-status"
              label=""
              value={t(lang, 'drive.wake.held')}
              state="ok"
            />
          )}
        </div>
      </header>

      {/* Hazard card and speed ring */}
      <section
        data-area="hazard"
        id="main"
        style={{ gridArea: 'hazard' }}
        aria-label={t(lang, 'drive.title')}
        className="min-w-0 px-3 pb-2 landscape:pb-0"
      >
        <HazardCard
          status={status}
          alert={frame?.alert ?? null}
          lang={lang}
          finishedGapM={outcome?.stopGapM ?? null}
          visibilityM={outcome?.visibilityM ?? visibilityM}
          cruiseKmh={outcome?.cruiseKmh ?? 0}
          onWhy={() => setWhyOpen(true)}
        />
      </section>
      <section
        data-area="speed"
        style={{ gridArea: 'speed' }}
        className="flex min-h-0 min-w-0 items-center justify-center px-3 py-2"
      >
        <SpeedRing speedMps={speedMps} safeSpeedMps={safeSpeedMps} lang={lang} />
      </section>

      {/* Footer: one huge primary action */}
      <footer data-area="footer" style={{ gridArea: 'footer' }} className="px-3 pb-3 pt-1">
        {toast && (
          <p
            role="status"
            data-testid="toast"
            className="mb-2 rounded-[4px] border border-d-border bg-d-surface px-4 py-3 text-[16px] font-medium"
          >
            {toast}
          </p>
        )}
        <div className="flex flex-col gap-2 landscape:flex-row">
          {running ? (
            <button
              type="button"
              onClick={onStop}
              data-testid="drive-stop"
              className="inline-flex min-h-[72px] flex-1 items-center justify-center gap-3 rounded-[4px] border-2 border-d-text bg-d-surface text-[24px] font-semibold"
            >
              <Square className="size-6 fill-current" aria-hidden />
              {t(lang, 'drive.stop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={onStart}
              data-testid="drive-start"
              className="inline-flex min-h-[72px] flex-1 items-center justify-center gap-3 rounded-[4px] bg-d-btn-bg text-[24px] font-semibold text-d-btn-fg"
            >
              <Play className="size-6 fill-current" aria-hidden />
              {status === 'finished' ? t(lang, 'drive.again') : t(lang, 'drive.start')}
            </button>
          )}
          <button
            type="button"
            onClick={onFogReport}
            data-testid="fog-report"
            className="inline-flex min-h-12 flex-1 items-center justify-center gap-3 rounded-[4px] border border-d-border bg-d-surface text-[18px] font-semibold"
          >
            <CloudFog className="size-6" aria-hidden />
            {t(lang, 'drive.denseFog')}
          </button>
        </div>
      </footer>

      {whyOpen && frame && (
        <WhySheet alert={frame.alert} lang={lang} onClose={() => setWhyOpen(false)} />
      )}
    </div>
  );
}
