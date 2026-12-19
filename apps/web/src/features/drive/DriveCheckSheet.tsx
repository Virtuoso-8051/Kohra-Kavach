import type { RuntimeConfig } from '@kk/core/protocol';
import { CheckCircle2, CircleAlert, Info, Loader2, Play, RotateCcw, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { roadCandidates } from '../../lib/corridors';
import { useOnline } from '../../lib/hooks';
import type { WakeLockState } from '../../lib/hooks';
import { VOICE_CLIP } from '../../lib/audio/voiceLibrary';
import type { Lang } from '../../lib/i18n';
import { useRealtimeStore } from '../../lib/realtime';
import { corridorAt } from '../../live/corridorAuto';
import {
  DRIVE_CHECK,
  checkSummary,
  evaluateDriveCheck,
  type CheckTone,
} from '../../live/driveCheck';
import { mqttPing } from '../../live/mqttPing';
import { useLiveStore } from '../../live/session';
import { useSensorStore } from '../../live/sensorHub';
import { useLiveSettings } from '../../live/settings';
import { Sheet } from './Sheet';
import { useRoadOptions } from './roadOptions';
import type { useVoice } from './useVoice';

const S = {
  title: { en: 'Check before you drive', hi: 'चलने से पहले जाँच' },
  running: { en: 'Checking… (5 seconds)', hi: 'जाँच हो रही है… (5 सेकंड)' },
  ready: { en: 'All good — ready to drive', hi: 'सब ठीक — चलने के लिए तैयार' },
  risky: {
    en: 'You can drive, but fix the amber items for reliable warnings',
    hi: 'चल सकते हैं, पर भरोसेमंद चेतावनी के लिए पीली चीज़ें ठीक करें',
  },
  blocked: {
    en: 'Fix the red items: warnings cannot reach you now',
    hi: 'लाल चीज़ें ठीक करें: अभी चेतावनी आप तक नहीं पहुँचेगी',
  },
  again: { en: 'Check again', hi: 'फिर से जाँचें' },
  start: { en: 'Start journey', hi: 'यात्रा शुरू करें' },
} as const;

const ICON: Record<CheckTone, typeof CheckCircle2> = {
  ok: CheckCircle2,
  warn: CircleAlert,
  bad: XCircle,
  pending: Loader2,
  info: Info,
};
const COLOR: Record<CheckTone, string> = {
  ok: 'text-d-safe',
  warn: 'text-d-warning',
  bad: 'text-d-critical',
  pending: 'text-d-muted animate-spin',
  info: 'text-d-advisory',
};

interface NetworkInformationLike {
  type?: string;
}
type Battery = { level: number; charging: boolean } | null | 'unsupported';

/**
 * One-tap self-test before a drive, for non-technical drivers: seven plain-language rows, each
 * green / amber / red, done in five seconds (GPS fix and accuracy, motion sensor, mobile data vs
 * Wi-Fi/hotspot, warning-service round trip, a spoken test phrase, road detected, battery saver).
 * The sensors and the connection were started by the tap that opened it.
 */
export function DriveCheckSheet({
  lang,
  voice,
  onClose,
  onStart,
}: {
  lang: Lang;
  config: RuntimeConfig | null;
  voice: ReturnType<typeof useVoice>;
  wake: WakeLockState;
  onClose: () => void;
  onStart: () => void;
}) {
  const [run, setRun] = useState(0);
  const [done, setDone] = useState(false);
  const [voicePlayed, setVoicePlayed] = useState<boolean | null>(null);
  const [ping, setPing] = useState<{ rttMs: number | null; lost: boolean }>({
    rttMs: null,
    lost: false,
  });
  const [road, setRoad] = useState<{ checked: boolean; name: string | null }>({
    checked: false,
    name: null,
  });
  const [battery, setBattery] = useState<Battery>(null);
  const sensors = useSensorStore();
  const rtStatus = useRealtimeStore((s) => s.status);
  const transport = useLiveStore((s) => s.transport);
  const online = useOnline();
  const choice = useLiveSettings((s) => s.corridor);
  const roads = useRoadOptions(lang);
  const fix = sensors.gps.last;
  const play = voice.play;

  // The five-second window and the spoken test phrase (re-run with "Check again").
  useEffect(() => {
    setDone(false);
    setVoicePlayed(null);
    setPing({ rttMs: null, lost: false });
    const id = window.setTimeout(() => setDone(true), DRIVE_CHECK.durationMs);
    play([VOICE_CLIP.soundCheck], 1, (played) => setVoicePlayed(played));
    return () => window.clearTimeout(id);
  }, [run, play]);

  // Round trip through AWS IoT Core as soon as the connection is up.
  useEffect(() => {
    if (transport === 'loopback' || rtStatus !== 'connected') return;
    let cancelled = false;
    void mqttPing(2).then((r) => {
      if (cancelled || !r) return;
      setPing({ rttMs: r.medianMs, lost: r.medianMs === null });
    });
    return () => {
      cancelled = true;
    };
  }, [rtStatus, transport, run]);

  // Road under the fix, among the roads of the current choice (heading-aware, as in a journey).
  const fixKey = fix ? `${fix.lat.toFixed(5)},${fix.lon.toFixed(5)}` : '';
  useEffect(() => {
    if (!fix) return;
    let cancelled = false;
    void roadCandidates(choice)
      .then((cands) => {
        if (cancelled) return;
        const hit = corridorAt(cands, fix);
        setRoad({ checked: true, name: hit ? roads.roadName(hit.corridor) : null });
      })
      .catch(() => !cancelled && setRoad({ checked: true, name: null }));
    return () => {
      cancelled = true;
    };
    // The fix position (rounded) decides; not every new fix object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fixKey, choice, run]);

  useEffect(() => {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    if (typeof nav.getBattery !== 'function') {
      setBattery('unsupported');
      return;
    }
    void nav
      .getBattery()
      .then((b) => setBattery({ level: b.level, charging: b.charging }))
      .catch(() => setBattery('unsupported'));
  }, [run]);

  const connectionType =
    (navigator as Navigator & { connection?: NetworkInformationLike }).connection?.type ?? null;
  const rows = useMemo(
    () =>
      evaluateDriveCheck(
        {
          done,
          secure: sensors.secure,
          gps: {
            supported: sensors.gps.supported,
            hasFix: fix !== null,
            accuracyM: sensors.gps.accuracyM,
            errorCode: sensors.gps.errorCode,
          },
          motion: {
            supported: sensors.motion.supported,
            events: sensors.motion.events,
            error: sensors.motion.error,
          },
          connectionType,
          online,
          link: {
            transport,
            connected: transport === 'loopback' || rtStatus === 'connected',
            rttMs: ping.rttMs,
            lost: ping.lost,
          },
          voicePlayed,
          road,
          battery,
        },
        lang,
      ),
    [
      done,
      sensors,
      fix,
      connectionType,
      online,
      transport,
      rtStatus,
      ping,
      voicePlayed,
      road,
      battery,
      lang,
    ],
  );
  const summary = checkSummary(rows);

  return (
    <Sheet
      title={S.title[lang]}
      onClose={onClose}
      testId="drive-check"
      footer={
        <div className="flex flex-col gap-2">
          <p
            role="status"
            data-testid="drive-check-summary"
            data-summary={summary}
            className={cn(
              'text-[17px] font-bold',
              summary === 'ready' && 'text-d-safe',
              summary === 'risky' && 'text-d-warning',
              summary === 'blocked' && 'text-d-critical',
            )}
          >
            {summary === 'running' ? S.running[lang] : S[summary][lang]}
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setRun((r) => r + 1)}
              data-testid="drive-check-again"
              className="inline-flex min-h-14 flex-1 items-center justify-center gap-2 rounded-[14px] border-2 border-d-border bg-d-surface text-[17px] font-bold"
            >
              <RotateCcw className="size-5" aria-hidden />
              {S.again[lang]}
            </button>
            <button
              type="button"
              onClick={onStart}
              data-testid="drive-check-start"
              className="kk-go inline-flex min-h-14 flex-[1.4] items-center justify-center gap-2 rounded-[14px] text-[18px] font-bold"
            >
              <Play className="size-5 fill-current" aria-hidden />
              {S.start[lang]}
            </button>
          </div>
        </div>
      }
    >
      <ul className="divide-y divide-d-border" data-testid="drive-check-list">
        {rows.map((r) => {
          const Icon = ICON[r.state];
          return (
            <li
              key={r.id}
              data-check={r.id}
              data-state={r.state}
              className="flex items-start gap-3 py-3"
            >
              <Icon className={cn('mt-0.5 size-7 shrink-0', COLOR[r.state])} aria-hidden />
              <div className="min-w-0">
                <p className="text-[17px] font-bold leading-tight">
                  {r.title}
                  <span className="sr-only"> · {r.state}</span>
                </p>
                <p className="mt-0.5 text-[15px] leading-snug text-d-muted">{r.detail}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
