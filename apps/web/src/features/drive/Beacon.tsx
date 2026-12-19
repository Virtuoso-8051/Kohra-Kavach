import { LocateOff, MapPinOff, ShieldCheck, WifiOff } from 'lucide-react';
import { distanceParts } from '../../lib/format';
import { t, type Lang } from '../../lib/i18n';
import type { Beacon as BeaconState, BeaconLine } from './beaconState';
import { ds } from './strings';

/** The one short line under the beacon, in the chosen language. */
export function beaconText(lang: Lang, line: BeaconLine, navigating = false): string {
  switch (line.id) {
    case 'brakeNow':
      return line.s !== null ? ds(lang, 'bBrakeNowS', { s: line.s }) : ds(lang, 'bBrakeNow');
    case 'slowTo':
      return ds(lang, 'bSlowTo', { kmh: line.kmh });
    case 'slowDown':
      return line.s !== null ? ds(lang, 'bSlowDownS', { s: line.s }) : ds(lang, 'bSlowDown');
    case 'stoppedAhead':
      return line.n > 1 ? ds(lang, 'bStoppedAheadN', { n: line.n }) : ds(lang, 'bStoppedAhead');
    case 'keepGap':
      return ds(lang, 'bKeepGap', { s: line.s, m: line.m });
    case 'tooClose':
      return ds(lang, 'bTooClose', { m: line.m });
    case 'clear':
      return ds(lang, 'bClear');
    case 'noLink':
      return ds(lang, 'bNoLink');
    case 'noGps':
      return ds(lang, 'bNoGps');
    case 'gpsLost':
      return ds(lang, 'bGpsLost');
    case 'noRoad':
      return ds(lang, navigating ? 'offKavachNav' : 'offKavach');
    case 'searching':
      return ds(lang, 'bSearching');
  }
}

const PAUSED_ICON = {
  NO_LINK: WifiOff,
  NO_GPS: LocateOff,
  GPS_LOST: LocateOff,
  NO_ROAD: MapPinOff,
  SEARCHING: MapPinOff,
} as const;

/**
 * ONE status circle for every screen size: colour = what to do (green / amber / red / grey paused),
 * the number = the real along-road distance (m under 1 km, km with one decimal above), a pulsing
 * ring when the driver must act. Never colour alone: the number, an icon or a word is always inside
 * and the line under it says it in words.
 */
export function Beacon({ beacon, lang }: { beacon: BeaconState; lang: Lang }) {
  const d = beacon.distanceM !== null ? distanceParts(beacon.distanceM) : null;
  const unit = d ? (d.unit === 'km' ? t(lang, 'drive.km') : t(lang, 'drive.m')) : '';
  const Paused =
    beacon.tone === 'PAUSED' ? PAUSED_ICON[beacon.cause as keyof typeof PAUSED_ICON] : null;
  const label = ds(lang, 'bLabel', {
    state: [d ? `${d.value} ${unit} ${ds(lang, 'bAhead')}` : '', beaconText(lang, beacon.line)]
      .filter(Boolean)
      .join(' · '),
  });
  return (
    <div
      className="kk-beacon"
      role="img"
      aria-label={label}
      data-testid="beacon"
      data-tone={beacon.tone}
      data-cause={beacon.cause}
      data-level={beacon.level}
      data-pulse={beacon.pulse}
      data-distance={beacon.distanceM !== null ? Math.round(beacon.distanceM) : ''}
      data-time={beacon.timeS ?? ''}
      data-badge={beacon.badge ?? ''}
    >
      <span aria-hidden className="kk-beacon-ring" />
      <span aria-hidden className="kk-beacon-ring kk-beacon-ring-2" />
      <span aria-hidden className="kk-beacon-core">
        {d ? (
          <>
            <span className="kk-beacon-num tabular" data-testid="beacon-distance">
              {d.value}
            </span>
            <span className="kk-beacon-unit">{unit}</span>
          </>
        ) : Paused ? (
          <>
            <Paused className="kk-beacon-icon" />
            <span className="kk-beacon-word">{ds(lang, 'bPaused')}</span>
          </>
        ) : (
          <>
            <ShieldCheck className="kk-beacon-icon" />
            <span className="kk-beacon-word">{ds(lang, 'bSafe')}</span>
          </>
        )}
      </span>
      {beacon.badge && (
        <span
          className="kk-beacon-badge"
          title={ds(lang, beacon.badge === 'NO_LINK' ? 'bBadgeLink' : 'bBadgeGps')}
        >
          {beacon.badge === 'NO_LINK' ? (
            <WifiOff className="size-4" aria-hidden />
          ) : (
            <LocateOff className="size-4" aria-hidden />
          )}
        </span>
      )}
    </div>
  );
}
