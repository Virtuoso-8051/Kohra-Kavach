/**
 * Drive mode v3: map-first navigation. The live map fills the screen; glass overlays carry the
 * alert banner (top), the speed / safe speed / status strip and one big Start or Stop (bottom).
 * Drive is always live (sensors, detection, AWS IoT); the scripted demo has no entry here.
 */
import {
  Clapperboard,
  HardDrive,
  Loader2,
  Moon,
  Play,
  Square,
  Sun,
  SunMoon,
  X,
} from 'lucide-react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { StatusChip } from '../../components/StatusChip';
import { beep, primeBeep } from '../../lib/audio/beep';
import { loadCorridorIndex, nearestCorridor } from '../../lib/corridors';
import { useConfigStore } from '../../lib/config';
import { useDocumentTitle, useOnline, useRuntimeConfig, useWakeLock } from '../../lib/hooks';
import { t, useLangStore, type MsgId } from '../../lib/i18n';
import { useRealtimeStore } from '../../lib/realtime';
import { useRecorderStore } from '../../lib/recorder';
import { FOLLOW_PARAMS, evaluateFollowing } from '../../live/following';
import { onLocationGranted, waitForFirstFix, type LocationProblem } from '../../live/permissions';
import {
  emitSync,
  openPreflight,
  selectCorridor,
  useLiveStore,
  wantsLoopback,
} from '../../live/session';
import { sensorHub, useSensorStore } from '../../live/sensorHub';
import { useLiveSettings } from '../../live/settings';
import { useTrafficStore } from '../../live/traffic';
import { RecordingsPanel } from '../live/RecordingsPanel';
import { DriveStrip } from './DriveStrip';
import { HazardCard } from './HazardCard';
import { LiveDiagnostics, LiveStrip } from './LiveStrip';
import { LiveSheet } from './LiveSheet';
import { LocationHelp } from './LocationHelp';
import { SafetyChip, safetyLevel } from './SafetyChip';
import { Sheet } from './Sheet';
import { WhySheet } from './WhySheet';
import {
  resetDriveStore,
  startLiveDrive,
  stopLiveDrive,
  useDriveStore,
  wireDriveStore,
} from './driveStore';
import { useDrivePalette } from './useDrivePalette';
import { ds } from './strings';
import { useVoice } from './useVoice';
import './drive.css';

const PALETTE_ICON = { auto: SunMoon, day: Sun, night: Moon } as const;
const DriveMap = lazy(() => import('./DriveMap'));
type Obstruction = { top: number; bottom: number; left: number };
const TOAST_MS = 4500;
/** One-tap start waits this long for the first GPS fix (to pick the road) before starting anyway. */
const FIX_WAIT_MS = 20_000;

function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}
const CHIP = 'min-h-7 gap-1.5 px-2.5 text-[12px]';

/** Basemap for the palette: the AWS style takes `color-scheme=Light|Dark`. */
function styleForPalette(url: string | null, palette: 'day' | 'night'): string | null {
  if (!url) return null;
  return palette === 'night' ? url.replace(/color-scheme=Light/i, 'color-scheme=Dark') : url;
}

export function DrivePage() {
  useDocumentTitle('Drive · Kohra Kavach');
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  const status = useDriveStore((s) => s.status);
  const frame = useDriveStore((s) => s.frame);
  const online = useOnline();
  const running = status === 'running';
  const config = useRuntimeConfig();
  const cfg = config.status === 'ready' ? config.config : null;
  const [sheet, setSheet] = useState<null | 'live' | 'recordings'>(null);
  const [flash, setFlash] = useState(false);
  const wake = useWakeLock(running || sheet === 'live');
  const voice = useVoice(running);
  const gps = useSensorStore((s) => s.gps);
  const rtStatus = useRealtimeStore((s) => s.status);
  const transport = useLiveStore((s) => s.transport);
  const detect = useLiveStore((s) => s.detect);
  const corridor = useLiveStore((s) => s.corridor);
  const index = useLiveStore((s) => s.index);
  const livePos = useLiveStore((s) => s.stats?.position ?? null);
  const liveMode = useLiveStore((s) => s.mode);
  const vehicles = useTrafficStore((s) => s.vehicles);
  const [busy, setBusy] = useState<null | 'locating' | 'starting'>(null);
  const [locProblem, setLocProblem] = useState<LocationProblem | null>(null);
  const recActive = useRecorderStore((s) => s.activeId !== null);
  const paletteAt = useMemo(() => {
    if (frame?.location) return frame.location;
    if (gps.last) return { lat: gps.last.lat, lon: gps.last.lon };
    if (!corridor) return null;
    const [w, s, e, n] = corridor.bbox;
    return { lat: (s + n) / 2, lon: (w + e) / 2 };
  }, [frame?.location, gps.last, corridor]);
  const { mode, palette, cycle } = useDrivePalette(paletteAt);
  const [whyOpen, setWhyOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    wireDriveStore();
    return () => resetDriveStore();
  }, []);

  // Show the road on the map before anything starts (the nearest corridor is picked again once
  // the first GPS fix arrives in the pre-flight sheet).
  useEffect(() => {
    if (!useLiveStore.getState().corridor)
      void selectCorridor({ corridor: useLiveSettings.getState().corridor });
  }, [index]);

  const speedMps = running ? (frame?.speedMps ?? 0) : 0;
  const safeSpeedMps = running ? (frame?.safeSpeedMps ?? Infinity) : Infinity;
  const visibilityM = running ? (frame?.visibilityM ?? Infinity) : Infinity;
  const fogCategory = frame?.fogCategory ?? 'CLEAR';
  const fogKnown = Number.isFinite(visibilityM);
  const level = running && frame ? frame.alert.level : 'NONE';

  // Spoken-style announcement (and caption) whenever the level changes.
  useEffect(() => {
    if (!frame || !running) {
      setAnnounce('');
      return;
    }
    const a = frame.alert;
    const d =
      a.gapM !== null && a.gapM > 0
        ? `${a.gapM >= 995 ? `${(a.gapM / 1000).toFixed(1)} ${t(lang, 'drive.km')}` : `${Math.round(a.gapM / 10) * 10} ${t(lang, 'drive.m')}`}`
        : '';
    setAnnounce(t(lang, `announce.${a.level}` as MsgId, { d }));
    // Announce on level changes only (distance changes continuously), so `frame` is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, lang, running]);

  useEffect(() => {
    if (!running) setWhyOpen(false);
  }, [running]);

  // Overlay footprint: the map keeps my arrow and the queue in the clear area, and the map
  // attribution above the bottom strip.
  const [obstruct, setObstruct] = useState<Obstruction>({ top: 0, bottom: 0, left: 0 });
  const topRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const top = topRef.current;
    const bottom = bottomRef.current;
    if (!root || !top || !bottom || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = root.getBoundingClientRect();
        const tr = top.getBoundingClientRect();
        const br = bottom.getBoundingClientRect();
        const side = r.width > r.height * 1.15;
        const bottomH = Math.round(r.bottom - br.top);
        root.style.setProperty('--kk-bottom-h', `${bottomH + 8}px`);
        const next: Obstruction = side
          ? { top: 76, bottom: bottomH, left: Math.round(tr.right - r.left) }
          : { top: Math.round(tr.bottom - r.top), bottom: bottomH, left: 0 };
        setObstruct((o) =>
          o.top === next.top && o.bottom === next.bottom && o.left === next.left ? o : next,
        );
      });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    ro.observe(top);
    ro.observe(bottom);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  /** Sensors, permissions, IoT and the clock start from a tap (the location prompt needs it). */
  const startSensorsFromTap = useCallback(() => {
    voice.unlock();
    primeBeep();
    // A denied or switched-off location never recovers inside the old watch: ask again.
    const g = useSensorStore.getState();
    if (g.running && !g.gps.last) sensorHub.restartGps();
    void openPreflight(cfg);
    // Config not loaded yet: sensors started above (inside the tap); connect once it arrives.
    if (!cfg)
      void useConfigStore
        .getState()
        .load()
        .then((r) => (r.status === 'ready' ? openPreflight(r.config) : undefined));
  }, [voice, cfg]);

  /**
   * One-tap Start journey: road = nearest corridor to the first fix, Normal thresholds, pre-flight
   * silent. Only a missing location permission stops it (with the steps to fix it).
   */
  const onStart = useCallback(() => {
    if (busy) return;
    setLocProblem(null);
    setBusy('locating');
    startSensorsFromTap();
    void (async () => {
      const r = await waitForFirstFix(FIX_WAIT_MS);
      if (r.kind === 'problem') {
        setLocProblem(r.problem);
        setBusy(null);
        return;
      }
      setBusy('starting');
      const index = useLiveStore.getState().index ?? (await loadCorridorIndex().catch(() => null));
      const near = r.kind === 'fix' && index ? nearestCorridor(index, r.fix.lat, r.fix.lon) : null;
      useLiveStore.setState({ roadNearby: r.kind === 'fix' ? near !== null : null });
      const st = useConfigStore.getState().state;
      const ok = await startLiveDrive(
        { source: 'live', corridor: near?.entry.id ?? 'auto', mode: 'NORMAL', cw: 'auto' },
        st.status === 'ready' ? st.config : cfg,
      );
      setBusy(null);
      if (!ok) setToast(useLiveStore.getState().error ?? 'Could not start');
      else if (r.kind === 'timeout') setToast(ds(lang, 'gpsWeak'));
      else if (!near) setToast(ds(lang, 'noRoad'));
    })();
  }, [busy, startSensorsFromTap, cfg, lang]);

  // Location allowed in the browser while the help is open: start without another tap.
  const onStartRef = useRef(onStart);
  useEffect(() => {
    onStartRef.current = onStart;
  }, [onStart]);
  useEffect(() => {
    if (!locProblem) return;
    return onLocationGranted(() => onStartRef.current());
  }, [locProblem]);

  /** Developer test mode: the full sheet (road, thresholds, pre-flight list). */
  const onTestMode = useCallback(() => {
    setSheet('live');
    startSensorsFromTap();
  }, [startSensorsFromTap]);
  const onLiveStart = useCallback(() => {
    voice.unlock();
    primeBeep();
    const { corridor: c, mode: m, cw } = useLiveSettings.getState();
    const st = useConfigStore.getState().state;
    useLiveStore.setState({ roadNearby: null });
    void startLiveDrive(
      { source: 'live', corridor: c, mode: m, cw },
      st.status === 'ready' ? st.config : cfg,
    ).then((ok) => {
      if (ok) setSheet(null);
    });
  }, [voice, cfg]);
  const onStop = useCallback(() => {
    void stopLiveDrive().then((meta) => {
      if (!meta) {
        setToast(ds(lang, 'notSaved'));
        return;
      }
      const s = useRecorderStore
        .getState()
        .sessions.find((x) => x.recordingId === meta.recordingId);
      const pending = s ? Math.max(0, s.chunksSealed - s.chunksUploaded) : meta.chunks;
      const canUpload = useConfigStore.getState().state.status === 'ready' || cfg !== null;
      setToast(
        !canUpload
          ? ds(lang, 'savedLocal')
          : pending > 0
            ? ds(lang, 'saved', { n: pending })
            : ds(lang, 'savedUploaded'),
      );
    });
  }, [lang, cfg]);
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

  // Following distance to the nearest Kohra Kavach vehicle ahead on my carriageway (2-second rule).
  const follow = useMemo(
    () =>
      evaluateFollowing({
        me:
          running && livePos && frame
            ? {
                cw: livePos.cw,
                chainageM: frame.chainageM,
                speedMps: frame.speedMps,
                accuracyM: gps.accuracyM,
              }
            : null,
        vehicles,
        nowMs: Date.now(),
        mode: liveMode ?? 'NORMAL',
      }),
    [running, livePos, frame, vehicles, gps.accuracyM, liveMode],
  );
  const safety = safetyLevel(follow, level);
  const alarm = running && safety === 'TOO_CLOSE';
  const lastBeep = useRef(0);
  useEffect(() => {
    if (!alarm) return;
    const now = Date.now();
    if (now - lastBeep.current < FOLLOW_PARAMS.beepEveryMs) return;
    lastBeep.current = now;
    beep(160, 1400);
    window.setTimeout(() => beep(160, 1400), 260);
    navigator.vibrate?.([200, 100, 200]);
  }, [alarm, frame]);

  const PaletteIcon = PALETTE_ICON[mode];
  const modeLabel = t(lang, `palette.${mode}` as MsgId);
  const loopback = wantsLoopback();
  // Short landscape phones: the status chips move to the left column so the strip stays one row.
  const chipsLeft = useMediaQuery('(orientation: landscape) and (max-height: 520px)');
  const basemapInLoopback = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).has('basemap');
    } catch {
      return false;
    }
  }, []);
  const styleUrl =
    loopback && !basemapInLoopback ? null : styleForPalette(cfg?.mapStyleUrl ?? null, palette);
  const satelliteUrl = loopback && !basemapInLoopback ? null : (cfg?.satelliteStyleUrl ?? null);

  const netLabel =
    transport === 'loopback' && (running || sheet)
      ? 'Loopback'
      : rtStatus === 'connected'
        ? 'AWS IoT'
        : rtStatus !== 'idle'
          ? rtStatus
          : online
            ? t(lang, 'chip.online')
            : t(lang, 'chip.offline');
  const netState =
    transport === 'loopback' && (running || sheet)
      ? 'ok'
      : rtStatus === 'connected'
        ? 'ok'
        : rtStatus === 'error' || rtStatus === 'offline' || !online
          ? 'bad'
          : rtStatus === 'idle'
            ? online
              ? 'ok'
              : 'bad'
            : 'warn';

  const chips = (
    <>
      {recActive && (
        <StatusChip
          testId="chip-rec"
          label={t(lang, 'chip.rec')}
          value=""
          state="bad"
          className={CHIP}
        />
      )}
      <StatusChip
        testId="chip-fog"
        label={t(lang, 'chip.fog')}
        value={
          fogKnown
            ? `${t(lang, `fog.${fogCategory}` as MsgId)} · ${Math.round(visibilityM)} ${t(lang, 'drive.m')}`
            : '–'
        }
        state={!fogKnown ? 'idle' : fogCategory === 'CLEAR' ? 'ok' : 'warn'}
        className={CHIP}
      />
      <StatusChip
        testId="chip-network"
        label=""
        value={netLabel}
        state={netState}
        className={CHIP}
      />
      <StatusChip
        testId="chip-gps"
        label={t(lang, 'chip.gps')}
        value={
          gps.error && !gps.last
            ? '!'
            : gps.accuracyM !== null
              ? `±${Math.round(gps.accuracyM)} ${t(lang, 'drive.m')}`
              : '–'
        }
        state={
          gps.accuracyM === null
            ? gps.error
              ? 'bad'
              : 'idle'
            : gps.accuracyM <= 15
              ? 'ok'
              : 'warn'
        }
        className={CHIP}
      />
    </>
  );

  return (
    <div
      ref={rootRef}
      data-palette={palette}
      lang={lang}
      data-testid="drive-root"
      data-status={status}
      data-level={level}
      className="kk-drive fixed inset-0 z-30 overflow-hidden bg-d-bg font-sans text-d-text"
    >
      {/* The map is the screen. */}
      <main id="main" aria-label={t(lang, 'drive.title')} className="absolute inset-0">
        {corridor ? (
          <Suspense fallback={null}>
            <DriveMap
              corridor={corridor}
              styleUrl={styleUrl}
              satelliteUrl={satelliteUrl}
              running={running}
              me={
                running && gps.last
                  ? { lat: gps.last.lat, lon: gps.last.lon, headingDeg: gps.last.headingDeg }
                  : null
              }
              matched={
                running && livePos
                  ? {
                      cw: livePos.cw,
                      chainageM: frame?.chainageM ?? livePos.chainageM,
                      bearingDeg: livePos.bearingDeg,
                    }
                  : null
              }
              speedMps={speedMps}
              tailChainageM={
                running && frame?.alert.hazard && frame.alert.gapM !== null
                  ? frame.alert.hazard.tailChainageM
                  : null
              }
              gapM={frame?.alert.gapM ?? null}
              level={level}
              lang={lang}
              obstruct={obstruct}
              night={palette === 'night'}
            />
          </Suspense>
        ) : (
          <div
            aria-hidden
            className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_30%,rgb(255_255_255/0.7),transparent_70%)]"
          />
        )}
      </main>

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

      {/* Top: controls, then the alert banner */}
      <div ref={topRef} className="kk-top z-10">
        <header className="flex items-center gap-2">
          <Link to="/" aria-label={t(lang, 'drive.exit')} className="kk-glass-btn">
            <X className="size-6" aria-hidden />
          </Link>
          <span
            data-testid="live-badge"
            className="kk-glass inline-flex min-h-11 min-w-0 items-center gap-2 rounded-[14px] px-3 py-1 text-[13px] font-bold"
          >
            <span
              aria-hidden
              className={
                running
                  ? 'size-2.5 shrink-0 rounded-full bg-d-safe'
                  : 'size-2.5 shrink-0 rounded-full bg-d-muted'
              }
            />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="uppercase tracking-wide">{t(lang, 'chip.live')}</span>
              {running && liveMode && liveMode !== 'NORMAL' && (
                <span
                  data-testid="thresholds-badge"
                  className="kk-mode truncate text-[11px] font-semibold"
                >
                  {liveMode === 'WALKING'
                    ? t(lang, 'drive.walkingTest')
                    : t(lang, 'drive.demoThresholds')}
                </span>
              )}
            </span>
          </span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={cycle}
            data-testid="palette-toggle"
            aria-label={t(lang, 'palette.label', { mode: modeLabel })}
            className="kk-glass-btn"
          >
            <PaletteIcon className="size-6" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setSheet('recordings')}
            data-testid="recordings-open"
            aria-label={t(lang, 'drive.recordings')}
            className="kk-glass-btn"
          >
            <HardDrive className="size-6" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
            data-testid={lang === 'en' ? 'lang-hi' : 'lang-en'}
            lang={lang === 'en' ? 'hi' : 'en'}
            aria-label={ds(lang, 'language')}
            className="kk-glass-btn text-[17px] font-bold"
          >
            {lang === 'en' ? 'हि' : 'EN'}
          </button>
        </header>
        <section aria-label={t(lang, 'drive.title')} className="flex min-h-0 flex-col gap-2">
          <HazardCard
            status={status}
            alert={running ? (frame?.alert ?? null) : null}
            lang={lang}
            onWhy={() => setWhyOpen(true)}
            spoken={level !== 'NONE' ? announce : ''}
            onTestMode={onTestMode}
          />
          {running && <LiveStrip lang={lang} />}
          {chipsLeft && (
            <div
              className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
              role="list"
              aria-label="Status"
            >
              {chips}
            </div>
          )}
        </section>
      </div>

      {/* Bottom: speed strip and the one primary action */}
      <div ref={bottomRef} className="kk-bottom z-10">
        {toast && (
          <p
            role="status"
            data-testid="toast"
            className="kk-glass absolute inset-x-0 bottom-full mb-2 rounded-[16px] px-4 py-3 text-[16px] font-semibold"
          >
            {toast}
          </p>
        )}
        <DriveStrip
          lang={lang}
          speedMps={speedMps}
          safeSpeedMps={safeSpeedMps}
          chips={chipsLeft ? null : chips}
          safety={running ? <SafetyChip lang={lang} follow={follow} alert={level} /> : null}
          alarm={alarm}
          action={
            running ? (
              <button
                type="button"
                onClick={onStop}
                data-testid="drive-stop"
                data-variant="stop"
                className="kk-go inline-flex min-h-[72px] min-w-0 flex-1 items-center justify-center gap-3 rounded-[18px] px-4 text-[24px] font-bold"
              >
                <Square className="size-6 shrink-0 fill-current" aria-hidden />
                {t(lang, 'drive.stop')}
              </button>
            ) : null
          }
        />
        {!running && (
          <button
            type="button"
            onClick={onStart}
            disabled={busy !== null}
            aria-busy={busy !== null}
            data-testid="drive-start"
            data-variant="start"
            data-busy={busy ?? ''}
            className="kk-go inline-flex min-h-[72px] items-center justify-center gap-3 rounded-[20px] px-6 text-[24px] font-bold disabled:cursor-wait"
          >
            {busy ? (
              <Loader2 className="size-6 animate-spin" aria-hidden />
            ) : (
              <Play className="size-6 fill-current" aria-hidden />
            )}
            {busy === 'locating'
              ? ds(lang, 'locating')
              : busy === 'starting'
                ? ds(lang, 'starting')
                : ds(lang, 'startJourney')}
          </button>
        )}
      </div>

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
      {locProblem && (
        <LocationHelp
          lang={lang}
          problem={locProblem}
          onRetry={onStart}
          onClose={() => setLocProblem(null)}
        />
      )}
      {sheet === 'recordings' && (
        <Sheet title={t(lang, 'drive.recordings')} onClose={closeSheet} testId="recordings-sheet">
          <div className="mb-4 rounded-[4px] border border-d-border bg-d-surface p-3">
            <button
              type="button"
              onClick={onSync}
              disabled={!running}
              data-testid="sync"
              className="inline-flex min-h-12 w-full items-center justify-center gap-3 rounded-[4px] border-2 border-d-text bg-d-bg text-[18px] font-semibold disabled:opacity-45"
            >
              <Clapperboard className="size-6" aria-hidden />
              {t(lang, 'drive.sync')}
            </button>
            <p className="mt-2 text-[14px] text-d-muted">{t(lang, 'drive.syncHelp')}</p>
          </div>
          {running && <LiveDiagnostics />}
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
