/**
 * The Drive beacon (one status circle): colour rules, the number in the circle, the one line, the
 * safe-speed display (never "426 km/h" in clear air), the visible causes of "no alarm possible",
 * and the voice that goes with each change.
 */
import { alertParams, safeSpeedMps } from '@kk/core/alert';
import type { AlertLevel } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { paramsView } from '../src/demo/demoFeed';
import {
  beaconState,
  displaySafeSpeedKmh,
  roadLimitMps,
  slowToKmh,
  type DriveHealth,
} from '../src/features/drive/beaconState';
import { beaconText } from '../src/features/drive/Beacon';
import {
  GPS_LOST_AFTER_MS,
  gpsHealth,
  hiddenNoticeS,
  roadHealth,
} from '../src/features/drive/health';
import type { AlertView } from '../src/features/drive/types';
import { VoicePlanner } from '../src/features/drive/voicePlan';
import { VOICE_TEXT } from '../src/lib/audio/voiceLibrary';
import type { FollowState } from '../src/live/following';

const P = alertParams();
const OK: DriveHealth = { linkDown: false, gps: 'ok', road: 'ok' };
const NO_FOLLOW: FollowState = {
  level: 'OK',
  gapM: null,
  timeGapS: null,
  recommendedGapM: 20,
  sid: null,
};

function alert(level: AlertLevel, o: Partial<AlertView> = {}): AlertView {
  const gap = o.gapM ?? 320;
  const v = o.speedMps ?? 7;
  return {
    level,
    targetLevel: level,
    rule: 'NO_HAZARD',
    holdRemainingS: null,
    hazard:
      level === 'NONE'
        ? null
        : {
            hazardId: 'rep-bike-stop',
            kind: 'STOPPED',
            status: 'CANDIDATE',
            confidence: 0.9,
            vehicles: 1,
            tailChainageM: 1000 + gap,
            tailSpeedMps: 0,
            firstSeenS: 0,
            path: 'FAST',
          },
    speedMps: v,
    gapM: level === 'NONE' ? null : gap,
    tailSpeedMps: 0,
    visibilityM: Infinity,
    timeToTailS: level === 'NONE' ? Infinity : gap / v,
    effectiveDistanceM: level === 'NONE' ? Infinity : gap,
    stopComfortM: 0,
    stopEmergencyM: 0,
    safeSpeedMps: Infinity,
    params: paramsView(P),
    explanation: null,
    source: 'LIVE',
    ...o,
  };
}

describe('beaconState: one circle, principled colours', () => {
  it('GREEN with nothing ahead, a good gap and a working link, GPS and road', () => {
    const b = beaconState({ alert: alert('NONE'), follow: NO_FOLLOW, health: OK });
    expect(b).toMatchObject({ tone: 'GREEN', cause: 'CLEAR', pulse: 'none', distanceM: null });
    expect(beaconText('en', b.line)).toBe('No stopped vehicles ahead');
  });

  it('AMBER for a stopped vehicle reported ahead (ADVISORY) with the along-road gap in the circle', () => {
    const b = beaconState({
      alert: alert('ADVISORY', { gapM: 1840 }),
      follow: NO_FOLLOW,
      health: OK,
    });
    expect(b).toMatchObject({ tone: 'AMBER', cause: 'HAZARD', distanceM: 1840, timeS: null });
    expect(beaconText('en', b.line)).toBe('Stopped vehicle ahead');
  });

  it('RED (slow pulse) at WARNING with time to reach; RED fast "Brake now" at CRITICAL', () => {
    const w = beaconState({
      alert: alert('WARNING', { gapM: 300, speedMps: 8 }),
      follow: NO_FOLLOW,
      health: OK,
    });
    expect(w).toMatchObject({ tone: 'RED', pulse: 'slow', distanceM: 300, timeS: 38 });
    expect(beaconText('en', w.line)).toBe('Slow down · reach in 38 s');
    const c = beaconState({
      alert: alert('CRITICAL', { gapM: 40, speedMps: 8 }),
      follow: NO_FOLLOW,
      health: OK,
    });
    expect(c).toMatchObject({ tone: 'RED', pulse: 'fast', distanceM: 40, timeS: 5 });
    expect(beaconText('en', c.line)).toBe('Brake now · 5 s');
    expect(beaconText('hi', c.line)).toContain('ब्रेक');
  });

  it('RED shows d_eff (where I meet a queue growing towards me), AMBER the plain gap', () => {
    // Queue tail 400 m ahead growing towards me at 2 m/s, I drive 8 m/s: t* = 40 s, d_eff = 320 m.
    const a = alert('WARNING', {
      gapM: 400,
      speedMps: 8,
      tailSpeedMps: -2,
      timeToTailS: 40,
      effectiveDistanceM: 320,
    });
    expect(beaconState({ alert: a, follow: NO_FOLLOW, health: OK }).distanceM).toBe(320);
    expect(
      beaconState({ alert: { ...a, level: 'ADVISORY' }, follow: NO_FOLLOW, health: OK }).distanceM,
    ).toBe(400);
  });

  it('"Slow to X km/h" only when stopping before the tail needs a lower speed than mine', () => {
    // 60 m ahead at 20 m/s: core stopBeforeTail (t_r 1.5 s, b 4 m/s²) = 4(-1.5 + sqrt(2.25 + 30)) = 16.7 m/s.
    const a = alert('WARNING', { gapM: 60, speedMps: 20 });
    expect(slowToKmh(a)).toBe(60);
    expect(beaconText('en', beaconState({ alert: a, follow: NO_FOLLOW, health: OK }).line)).toBe(
      'Slow to 60 km/h',
    );
    expect(slowToKmh(alert('WARNING', { gapM: 300, speedMps: 8 }))).toBeNull();
  });

  it('following distance: AMBER under 2 s ("Keep 2 s gap"), RED fast under 1 s', () => {
    const close: FollowState = {
      level: 'CLOSE',
      gapM: 21,
      timeGapS: 1.5,
      recommendedGapM: 28,
      sid: 'x',
    };
    const b = beaconState({ alert: alert('NONE'), follow: close, health: OK });
    expect(b).toMatchObject({ tone: 'AMBER', cause: 'FOLLOW', distanceM: 21 });
    expect(beaconText('en', b.line)).toBe('Keep 2 s gap · 30 m');
    const r = beaconState({
      alert: alert('NONE'),
      follow: { ...close, level: 'TOO_CLOSE', gapM: 9 },
      health: OK,
    });
    expect(r).toMatchObject({ tone: 'RED', pulse: 'fast', cause: 'FOLLOW' });
  });

  it('priority: CRITICAL > too close > WARNING > close > ADVISORY', () => {
    const tooClose: FollowState = { ...NO_FOLLOW, level: 'TOO_CLOSE', gapM: 9 };
    const close: FollowState = { ...NO_FOLLOW, level: 'CLOSE', gapM: 20 };
    const crit = beaconState({
      alert: alert('CRITICAL', { gapM: 30 }),
      follow: tooClose,
      health: OK,
    });
    expect(crit.cause).toBe('HAZARD');
    expect(beaconState({ alert: alert('WARNING'), follow: tooClose, health: OK }).cause).toBe(
      'FOLLOW',
    );
    expect(beaconState({ alert: alert('WARNING'), follow: close, health: OK }).cause).toBe(
      'HAZARD',
    );
    expect(beaconState({ alert: alert('ADVISORY'), follow: close, health: OK }).cause).toBe(
      'FOLLOW',
    );
  });

  it('never GREEN when nothing can warn: no link, no GPS, GPS lost, no road (grey PAUSED with the cause)', () => {
    const a = alert('NONE');
    const at = (h: Partial<DriveHealth>) =>
      beaconState({ alert: a, follow: NO_FOLLOW, health: { ...OK, ...h } });
    expect(at({ linkDown: true })).toMatchObject({ tone: 'PAUSED', cause: 'NO_LINK' });
    expect(beaconText('en', at({ linkDown: true }).line)).toBe('No connection — warnings paused');
    expect(at({ gps: 'waiting' })).toMatchObject({ tone: 'PAUSED', cause: 'NO_GPS' });
    expect(at({ gps: 'lost' })).toMatchObject({ tone: 'PAUSED', cause: 'GPS_LOST' });
    expect(at({ road: 'off' })).toMatchObject({ tone: 'PAUSED', cause: 'NO_ROAD' });
    expect(beaconText('en', at({ road: 'off' }).line, true)).toContain('navigation continues');
    expect(at({ road: 'searching' })).toMatchObject({ tone: 'PAUSED', cause: 'SEARCHING' });
  });

  it('a hazard stays on screen while offline, marked with a badge', () => {
    const b = beaconState({
      alert: alert('WARNING'),
      follow: NO_FOLLOW,
      health: { ...OK, linkDown: true },
    });
    expect(b).toMatchObject({ tone: 'RED', badge: 'NO_LINK' });
  });
});

describe('safe speed display: only when visibility limits the driver', () => {
  const vs = (V: number) => safeSpeedMps(V, P.reactionTimeS, P.decelSafeSpeedMps2);
  const limit = roadLimitMps([], P.fallbackSpeedLimitMps);

  it('field screenshot: 1927 m visibility gives 426 km/h mathematically, shown as nothing ("Clear")', () => {
    expect(Math.round(vs(1927) * 3.6)).toBe(426);
    expect(displaySafeSpeedKmh(vs(1927), limit)).toBeNull();
  });

  it('dense fog (120 m) limits to 92 km/h, shown rounded down to 90 below the 100 km/h fallback limit', () => {
    expect(displaySafeSpeedKmh(vs(120), limit)).toBe(90);
    expect(displaySafeSpeedKmh(vs(50), limit)).toBe(50);
  });

  it('uses the mapped light-vehicle limit when the corridor has one', () => {
    expect(roadLimitMps([{ vclass: 'LIGHT', limitKmh: 80 }], P.fallbackSpeedLimitMps)).toBeCloseTo(
      80 / 3.6,
    );
    // 120 m fog allows 92 km/h: above an 80 km/h road limit, so fog is not what limits.
    expect(displaySafeSpeedKmh(vs(120), 80 / 3.6)).toBeNull();
    expect(displaySafeSpeedKmh(Infinity, limit)).toBeNull();
  });
});

describe('health: visible causes of a silent phone', () => {
  it('GPS: waiting before the first fix, lost after 6 s without one', () => {
    expect(gpsHealth(true, null, 0)).toBe('waiting');
    expect(gpsHealth(true, 1000, 1000 + GPS_LOST_AFTER_MS)).toBe('ok');
    expect(gpsHealth(true, 1000, 1001 + GPS_LOST_AFTER_MS)).toBe('lost');
    expect(gpsHealth(false, null, 0)).toBe('ok');
  });
  it('road: searching until matched or declared off', () => {
    expect(roadHealth(true, false, false)).toBe('searching');
    expect(roadHealth(true, false, true)).toBe('off');
    expect(roadHealth(true, true, true)).toBe('ok');
  });
  it('background notice only after 3 s hidden', () => {
    expect(hiddenNoticeS(null, 5000)).toBeNull();
    expect(hiddenNoticeS(1000, 3500)).toBeNull();
    expect(hiddenNoticeS(1000, 9000)).toBe(8);
  });
});

describe('VoicePlanner: each beacon change speaks once, short', () => {
  const b = (level: AlertLevel, gapM = 320, h: Partial<DriveHealth> = {}) =>
    beaconState({ alert: alert(level, { gapM }), follow: NO_FOLLOW, health: { ...OK, ...h } });

  it('amber, red, countdown, brake, road clear; never twice for the same hazard', () => {
    const v = new VoicePlanner();
    expect(v.next(b('NONE'), 0)).toBeNull();
    expect(v.next(b('ADVISORY', 1200), 250)?.ids).toEqual(['stopped_ahead']);
    expect(v.next(b('ADVISORY', 1100), 500)).toBeNull();
    expect(v.next(b('WARNING', 520), 750)).toEqual({ ids: ['warn_stopped_ahead'], priority: 2 });
    expect(v.next(b('WARNING', 495), 1000)?.ids).toEqual(['dist_500']);
    // Flicker back to amber and red again: nothing repeated.
    expect(v.next(b('ADVISORY', 480), 1250)).toBeNull();
    expect(v.next(b('WARNING', 470), 1500)).toBeNull();
    expect(v.next(b('WARNING', 290), 1750)?.ids).toEqual(['dist_300']);
    expect(v.next(b('CRITICAL', 60), 2000)).toEqual({ ids: ['brake'], priority: 3 });
    expect(v.next(b('CRITICAL', 50), 2250)).toBeNull();
    expect(v.next(b('NONE'), 3000)?.ids).toEqual(['road_clear']);
    expect(v.next(b('NONE'), 3250)).toBeNull();
  });

  it('link lost and back, GPS lost: spoken once each', () => {
    const v = new VoicePlanner();
    v.next(b('NONE'), 0);
    expect(v.next(b('NONE', 0, { linkDown: true }), 250)?.ids).toEqual(['network_lost']);
    expect(v.next(b('NONE', 0, { linkDown: true }), 500)).toBeNull();
    expect(v.next(b('NONE'), 750)?.ids).toEqual(['network_restored']);
    expect(v.next(b('NONE', 0, { gps: 'lost' }), 1000)?.ids).toEqual(['gps_lost']);
    expect(v.next(b('NONE', 0, { gps: 'lost' }), 1250)).toBeNull();
  });

  it('too close: "Slow down." once', () => {
    const v = new VoicePlanner();
    const tc = beaconState({
      alert: alert('NONE'),
      follow: { ...NO_FOLLOW, level: 'TOO_CLOSE', gapM: 8 },
      health: OK,
    });
    expect(v.next(tc, 0)?.ids).toEqual(['slow_down']);
    expect(v.next(tc, 250)).toBeNull();
  });

  it('every phrase it can say exists in the clip library (en and hi)', () => {
    for (const id of [
      'stopped_ahead',
      'warn_stopped_ahead',
      'brake',
      'road_clear',
      'slow_down',
      'network_lost',
      'network_restored',
      'gps_lost',
      'kavach_paused',
      'sound_check',
      'dist_500',
      'dist_300',
      'dist_150',
    ]) {
      expect(VOICE_TEXT[id]?.en, id).toBeTruthy();
      expect(VOICE_TEXT[id]?.hi, id).toBeTruthy();
    }
  });
});
