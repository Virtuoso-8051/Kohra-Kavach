/**
 * Alert parameters. Values marked ENGINEERING are tuning choices with the reason in `note`;
 * they are candidates for replacement by MEASURED values from our recorded tests.
 * Provenance details and URLs are cross-checked against the private research notes before release.
 */
import { defineParams, valuesOf } from '../params/registry.js';

export const ALERT_PARAMS = defineParams('alert', {
  reactionTimeS: {
    value: 1.5,
    unit: 's',
    description: 'Driver perception-reaction time to an unexpected hazard, used in stopping distance.',
    range: [0.7, 3],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Green, M. (2000). "How long does it take to stop?" Transportation Human Factors 2(3), 195-216: ~1.5 s for unexpected events',
    },
  },
  decelComfortMps2: {
    value: 3.4,
    unit: 'm/s²',
    description: 'Comfortable deceleration most drivers can achieve while staying in control.',
    range: [2, 5],
    provenance: {
      kind: 'LITERATURE',
      ref: 'AASHTO, A Policy on Geometric Design of Highways and Streets (stopping sight distance design deceleration 3.4 m/s²)',
    },
  },
  decelEmergencyMps2: {
    value: 5.4,
    unit: 'm/s²',
    description: 'Emergency deceleration of a typical driver on a wet road (about 0.55 g).',
    range: [3, 9],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Fambro et al. (1997), NCHRP Report 400, Determination of Stopping Sight Distances (emergency braking around 0.55 g)',
    },
  },
  decelSafeSpeedMps2: {
    value: 4,
    unit: 'm/s²',
    description: 'Deceleration assumed when computing the fog safe speed (stop within what you can see).',
    range: [2, 8],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Between the comfortable (3.4) and emergency (5.4) values: firm braking on a damp road in fog.',
    },
  },
  advisoryRangeM: {
    value: 5000,
    unit: 'm',
    description: 'Show an ADVISORY banner for hazards ahead within this distance.',
    range: [1000, 10000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Matches the topic look-ahead (current band + 2 bands of 2 km = 4-6 km).',
    },
  },
  warningHorizonS: {
    value: 45,
    unit: 's',
    description: 'Escalate to WARNING when the follower would reach the queue tail within this time.',
    range: [15, 120],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'At 80 km/h, 45 s is about 1 km: enough to slow smoothly from expressway speed without panic braking.',
    },
  },
  warningMarginM: {
    value: 300,
    unit: 'm',
    description: 'Also WARNING when the effective distance is within comfortable stopping distance plus this margin.',
    range: [50, 1000],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Covers slow traffic where the 45 s horizon would be too short a distance.',
    },
  },
  criticalMarginM: {
    value: 50,
    unit: 'm',
    description: 'CRITICAL when the effective distance is within emergency stopping distance plus this margin.',
    range: [0, 300],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Small buffer for GPS error (5-10 m) and alert latency (about 1 s of travel).',
    },
  },
  deescalateHoldS: {
    value: 5,
    unit: 's',
    description: 'Hysteresis: a level must stay lower for this long before the alert de-escalates.',
    range: [0, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Prevents flickering alerts from GPS noise; escalation is always immediate.',
    },
  },
  minAlertSpeedMps: {
    value: 1,
    unit: 'm/s',
    description: 'Below this speed the follower gets at most an ADVISORY (it cannot run into the queue).',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'A stopped car would otherwise get a CRITICAL "BRAKE" alarm from the 50 m margin (d_eff = 0 <= D_emg(0) + 50). 1 m/s is above standstill GPS jitter and below walking pace.',
    },
  },
  cueMemoryS: {
    value: 600,
    unit: 's',
    description: 'Countdown cues already spoken for a hazard are remembered this long after it was last seen.',
    range: [10, 7200],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'A hazard that flickers out and back must not repeat its countdown.' },
  },
  countdownFirstM: {
    value: 500,
    unit: 'm',
    description: 'First spoken distance countdown during a WARNING.',
    range: [100, 2000],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Round numbers drivers can picture.' },
  },
  countdownSecondM: {
    value: 300,
    unit: 'm',
    description: 'Second spoken distance countdown.',
    range: [50, 1000],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Round numbers drivers can picture.' },
  },
  countdownThirdM: {
    value: 150,
    unit: 'm',
    description: 'Third spoken distance countdown.',
    range: [20, 500],
    provenance: { kind: 'ENGINEERING', ref: 'Kohra Kavach design', note: 'Round numbers drivers can picture.' },
  },
  // --- Drive screen: following distance, the status beacon and the safe-speed display -----------
  followSafeGapS: {
    value: 2,
    unit: 's',
    description: 'Following distance: a time gap to the Kohra Kavach vehicle ahead below this is too short (amber beacon).',
    range: [1, 4],
    provenance: {
      kind: 'REGULATION',
      ref: 'The "two-second rule" taught in driver handbooks, e.g. The Highway Code (UK), rule 126: at least a two-second gap on fast roads',
    },
  },
  followCriticalGapS: {
    value: 1,
    unit: 's',
    description: 'Following distance: a time gap below this is dangerous (red beacon, beep).',
    range: [0.5, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Below one reaction time (t_r = 1.5 s) a driver cannot respond before reaching the vehicle ahead; 1 s marks "act now" with margin for 1 Hz telemetry.',
    },
  },
  fallbackSpeedLimitMps: {
    value: 27.78,
    unit: 'm/s',
    description:
      'Road speed limit (100 km/h) used when the corridor has no mapped limit. The fog safe speed is shown only when it is below the road limit, i.e. when visibility is what limits the driver.',
    range: [8, 34],
    provenance: {
      kind: 'REGULATION',
      ref: 'Ministry of Road Transport and Highways (India), notification of 6 April 2018 on maximum speeds: 100 km/h for cars (M1) on four-lane national highways',
    },
  },
  coLocatedRadiusM: {
    value: 15,
    unit: 'm',
    description:
      'Another phone within this distance of mine (or within the GPS accuracy radii, if larger), moving like me, is in my own vehicle or right next to me: never an alarm source.',
    range: [5, 40],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Phone GPS error is 5-10 m in open sky (MEASURED on the 18/19 Dec field tests: two phones in one car 3-12 m apart); 15 m keeps a real vehicle 2 s ahead at 30 km/h (17 m) outside it.',
    },
  },
  coLocatedSpeedDiffMps: {
    value: 1.5,
    unit: 'm/s',
    description: 'Two phones count as one vehicle only while their speeds differ by at most this much.',
    range: [0.5, 6],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'GPS Doppler speed is good to about 0.5 m/s; 1.5 m/s (5 km/h) keeps a follower that is still rolling towards a stopped vehicle (19 Dec take 3: 2.5 m/s at 12-16 m) out of the merge, so it is warned.',
    },
  },
  coLocatedHoldS: {
    value: 5,
    unit: 's',
    description: 'Two phones are merged into one vehicle only after the co-location test has held for this long (unmerged at once).',
    range: [1, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'Five 1 Hz telemetry messages: a vehicle that merely passes or reaches another one is never merged, while two phones in one car merge within seconds of the start.',
    },
  },
  coLocatedHeadingDiffDeg: {
    value: 45,
    unit: 'deg',
    description: 'Two moving phones count as one vehicle only while their courses differ by at most this much.',
    range: [10, 90],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design',
      note: 'GPS course noise at low speed is 10-30°; oncoming or crossing traffic differs by 90° or more.',
    },
  },
});

export type AlertParams = ReturnType<typeof alertParams>;

/** Effective alert parameter values, optionally overridden (e.g. labelled demo mode). */
export function alertParams(overrides: Parameters<typeof valuesOf<typeof ALERT_PARAMS>>[1] = {}) {
  return valuesOf(ALERT_PARAMS, overrides);
}

/**
 * WALKING TEST (plan M3, labelled demo): two people walking on the filming road, the leader stops
 * and the follower must be warned. The registry values are car-scale (a 300 m warning margin, no
 * alert below 1 m/s); at walking pace (0.7-1.3 m/s, MEASURED on the 18 Dec field walk) the follower
 * would mostly get only the silent ADVISORY. Not for real driving.
 */
export const WALKING_TEST_ALERT_OVERRIDES = Object.freeze({
  minAlertSpeedMps: 0.3,
  warningHorizonS: 30,
  warningMarginM: 50,
  criticalMarginM: 15,
} satisfies NonNullable<Parameters<typeof alertParams>[0]>);
