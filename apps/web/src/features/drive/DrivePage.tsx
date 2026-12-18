import {
  Clapperboard,
  HardDrive,
  Moon,
  Play,
  Square,
  Sun,
  SunMoon,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { LangToggle } from '../../components/LangToggle';
import { StatusChip } from '../../components/StatusChip';
import { getDemoScenario } from '../../demo/demoFeed';
import { useDocumentTitle, useOnline, useRuntimeConfig, useWakeLock } from '../../lib/hooks';
import { beep } from '../../lib/audio/beep';
import { useRealtimeStore } from '../../lib/realtime';
import { useRecorderStore } from '../../lib/recorder';
import { emitSync, openPreflight, useLiveStore } from '../../live/session';
import { useSensorStore } from '../../live/sensorHub';
import { useLiveSettings } from '../../live/settings';
import { RecordingsPanel } from '../live/RecordingsPanel';
import { LiveSheet } from './LiveSheet';
import { LiveStrip } from './LiveStrip';
import { Sheet } from './Sheet';
import { t, useLangStore, type MsgId } from '../../lib/i18n';
import { HazardCard } from './HazardCard';
import { SpeedRing } from './SpeedRing';
import { WhySheet } from './WhySheet';
import {
  resetDriveStore,
  startDemoDrive,
  startLiveDrive,
  stopDemoDrive,
  stopLiveDrive,
  useDriveStore,
  wireDriveStore,
} from './driveStore';
import { useDrivePalette } from './useDrivePalette';
import { useVoice } from './useVoice';

const PALETTE_ICON = { auto: SunMoon, day: Sun, night: Moon } as const;
const DriveMap = lazy(() => import('./DriveMap'));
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
  const runningSource = useDriveStore((s) => s.source);
  const settings = useLiveSettings();
  const config = useRuntimeConfig();
  const cfg = config.status === 'ready' ? config.config : null;
  const [sheet, setSheet] = useState<null | 'live' | 'recordings'>(null);
  const [flash, setFlash] = useState(false);
  // While running, the session's source decides; while idle, the chosen source.
  const isLive = running ? runningSource === 'live' : settings.source === 'live';
  const wake = useWakeLock(running || sheet === 'live');
  const voice = useVoice(running);
  const gps = useSensorStore((s) => s.gps);
  const motion = useSensorStore((s) => s.motion);
  const rtStatus = useRealtimeStore((s) => s.status);
  const transport = useLiveStore((s) => s.transport);
  const detect = useLiveStore((s) => s.detect);
  const liveCorridor = useLiveStore((s) => s.corridor);
  const livePos = useLiveStore((s) => s.stats?.position ?? null);
  const recBytes = useRecorderStore(
    (s) => s.sessions.find((x) => x.recordingId === s.activeId)?.bytes ?? null,
  );
  const recActive = useRecorderStore((s) => s.activeId !== null);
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
  // In live mode nothing is known about the fog until the backend says so.
  const idle = useMemo(() => getDemoScenario().frames[0]!, []);
  const speedMps = frame?.speedMps ?? 0;
  const safeSpeedMps = frame?.safeSpeedMps ?? (isLive ? Infinity : idle.safeSpeedMps);
  const visibilityM = frame?.visibilityM ?? (isLive ? Infinity : idle.visibilityM);
  const fogCategory = frame?.fogCategory ?? (isLive ? 'CLEAR' : idle.fogCategory);
  const fogKnown = Number.isFinite(visibilityM);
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
    if (settings.source === 'live') {
      // Sensors, permissions, IoT and the clock start from this tap; the sheet shows the checks.
      setSheet('live');
      void openPreflight(cfg);
    } else startDemoDrive(speed);
  }, [voice, speed, settings.source, cfg]);
  const onLiveStart = useCallback(() => {
    voice.unlock();
    const { source, corridor, mode, role, cw } = useLiveSettings.getState();
    void startLiveDrive({ source, corridor, mode, role, cw }, cfg).then((ok) => {
      if (ok) setSheet(null);
    });
  }, [voice, cfg]);
  const onStop = useCallback(() => {
    if (useDriveStore.getState().source === 'live') void stopLiveDrive();
    else stopDemoDrive();
  }, []);
  const onSync = useCallback(() => {
    setFlash(true);
    // Beep and log at the first painted frame of the flash.
    requestAnimationFrame(() => {
      beep(300, 2000);
      emitSync();
    });
    window.setTimeout(() => setFlash(false), 400);
  }, []);
  const closeSheet = useCallback(() => setSheet(null), []);

  useEffect(() => {
    if (!detect || !running) return;
    setToast(t(lang, detect.published ? 'drive.stopDetected' : 'drive.stopDetectedOff'));
    // Only a new detection should toast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detect]);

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
        {isLive ? (
          <>
            <StatusChip
              testId="live-badge"
              label={t(lang, 'chip.live')}
              value=""
              state="ok"
              className="font-bold uppercase tracking-wide"
            />
            {settings.mode !== 'NORMAL' && (
              <StatusChip
                testId="thresholds-badge"
                label={
                  settings.mode === 'WALKING'
                    ? t(lang, 'drive.walkingTest')
                    : t(lang, 'drive.demoThresholds')
                }
                value=""
                state="warn"
                className="font-bold"
              />
            )}
          </>
        ) : (
          <StatusChip
            testId="demo-badge"
            label={t(lang, 'chip.demo')}
            value=""
            state="warn"
            className="font-bold uppercase tracking-wide"
          />
        )}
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
        <button
          type="button"
          onClick={() => setSheet('recordings')}
          data-testid="recordings-open"
          aria-label={t(lang, 'drive.recordings')}
          className="inline-flex size-12 shrink-0 items-center justify-center rounded-[4px] border border-d-border bg-d-surface"
        >
          <HardDrive className="size-6" aria-hidden />
        </button>
        <LangToggle large className="shrink-0" />
        <div
          className="order-last flex w-full items-center gap-2 overflow-x-auto [scrollbar-width:none] landscape:order-none landscape:w-auto landscape:min-w-0 landscape:flex-1"
          role="list"
          aria-label="Status"
        >
          {isLive && recActive && (
            <StatusChip
              testId="chip-rec"
              label={t(lang, 'chip.rec')}
              value={recBytes !== null ? `${Math.max(1, Math.round(recBytes / 1024))} KB` : ''}
              state="bad"
            />
          )}
          <StatusChip
            testId="chip-gps"
            label={t(lang, 'chip.gps')}
            value={
              !isLive
                ? t(lang, 'chip.simulated')
                : gps.error && !gps.last
                  ? '!'
                  : gps.accuracyM !== null
                    ? `±${Math.round(gps.accuracyM)} ${t(lang, 'drive.m')}`
                    : '…'
            }
            state={
              !isLive
                ? 'info'
                : gps.accuracyM === null
                  ? gps.error
                    ? 'bad'
                    : 'idle'
                  : gps.accuracyM <= 15
                    ? 'ok'
                    : 'warn'
            }
          />
          <StatusChip
            testId="chip-motion"
            label={t(lang, 'chip.motion')}
            value={
              !isLive
                ? t(lang, 'chip.simulated')
                : motion.rateHz !== null
                  ? `${Math.round(motion.rateHz)} Hz`
                  : '—'
            }
            state={!isLive ? 'info' : motion.rateHz !== null && motion.rateHz >= 20 ? 'ok' : 'warn'}
          />
          <StatusChip
            testId="chip-network"
            label={t(lang, 'chip.network')}
            value={
              isLive && transport === 'loopback'
                ? 'Loopback'
                : isLive && rtStatus !== 'idle'
                  ? rtStatus === 'connected'
                    ? 'AWS IoT'
                    : rtStatus
                  : online
                    ? t(lang, 'chip.online')
                    : t(lang, 'chip.offline')
            }
            state={
              isLive && transport !== 'loopback' && rtStatus !== 'idle'
                ? rtStatus === 'connected'
                  ? 'ok'
                  : rtStatus === 'error' || rtStatus === 'offline'
                    ? 'bad'
                    : 'warn'
                : online
                  ? 'ok'
                  : 'bad'
            }
          />
          <StatusChip
            testId="chip-fog"
            label={t(lang, 'chip.fog')}
            value={
              fogKnown
                ? `${t(lang, `fog.${fogCategory}` as MsgId)} · ${Math.round(visibilityM)} ${t(lang, 'drive.m')}`
                : '—'
            }
            state={!fogKnown ? 'idle' : fogCategory === 'CLEAR' ? 'ok' : 'warn'}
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
          {...(isLive ? { live: { role: settings.role, corridor: settings.corridor } } : {})}
        />
        {running && isLive && <LiveStrip lang={lang} />}
        {running && isLive && liveCorridor && (
          <Suspense fallback={null}>
            <DriveMap
              corridor={liveCorridor}
              styleUrl={transport === 'loopback' ? null : (cfg?.mapStyleUrl ?? null)}
              me={
                gps.last
                  ? { lat: gps.last.lat, lon: gps.last.lon, headingDeg: gps.last.headingDeg }
                  : null
              }
              matched={
                livePos
                  ? {
                      cw: livePos.cw,
                      chainageM: frame?.chainageM ?? livePos.chainageM,
                      bearingDeg: livePos.bearingDeg,
                    }
                  : null
              }
              tailChainageM={frame?.alert.hazard?.tailChainageM ?? null}
              level={level}
              speedMps={speedMps}
            />
          </Suspense>
        )}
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
        {!running && (
          <div
            role="group"
            aria-label={t(lang, 'drive.source.label')}
            className="mb-2 grid grid-cols-2 gap-2"
            data-testid="source-toggle"
          >
            {(['demo', 'live'] as const).map((src) => (
              <button
                key={src}
                type="button"
                aria-pressed={settings.source === src}
                data-testid={`source-${src}`}
                onClick={() => settings.set({ source: src })}
                className={
                  settings.source === src
                    ? 'min-h-12 rounded-[4px] border-2 border-d-text bg-d-surface text-[18px] font-semibold'
                    : 'min-h-12 rounded-[4px] border border-d-border bg-d-bg text-[18px] text-d-muted'
                }
              >
                {t(lang, `drive.source.${src}`)}
              </button>
            ))}
          </div>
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
              {settings.source === 'live'
                ? t(lang, 'drive.prepareLive')
                : status === 'finished'
                  ? t(lang, 'drive.again')
                  : t(lang, 'drive.start')}
            </button>
          )}
        </div>
      </footer>

      {whyOpen && frame && (
        <WhySheet alert={frame.alert} lang={lang} onClose={() => setWhyOpen(false)} />
      )}
      {sheet === 'live' && (
        <LiveSheet
          lang={lang}
          voice={voice.status}
          wake={wake}
          onStart={onLiveStart}
          onClose={closeSheet}
        />
      )}
      {sheet === 'recordings' && (
        <Sheet title={t(lang, 'drive.recordings')} onClose={closeSheet} testId="recordings-sheet">
          <div className="mb-4 rounded-[4px] border border-d-border bg-d-surface p-3">
            <button
              type="button"
              onClick={onSync}
              disabled={!(running && isLive)}
              data-testid="sync"
              className="inline-flex min-h-12 w-full items-center justify-center gap-3 rounded-[4px] border-2 border-d-text bg-d-bg text-[18px] font-semibold disabled:opacity-45"
            >
              <Clapperboard className="size-6" aria-hidden />
              {t(lang, 'drive.sync')}
            </button>
            <p className="mt-2 text-[14px] text-d-muted">{t(lang, 'drive.syncHelp')}</p>
          </div>
          <RecordingsPanel />
        </Sheet>
      )}
      {flash && (
        <div
          aria-hidden
          data-testid="sync-flash"
          className="pointer-events-none fixed inset-0 z-[70] bg-white"
        />
      )}
    </div>
  );
}
