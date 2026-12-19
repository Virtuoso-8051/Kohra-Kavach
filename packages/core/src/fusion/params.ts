/**
 * Fusion parameters (server-side hazard fusion, plan §6.4). Values marked ENGINEERING are tuning
 * choices with the reason in `note`; they are candidates for MEASURED values from recorded drives.
 */
import { defineParams, valuesOf } from '../params/registry.js';

const DESIGN = 'Kohra Kavach design (plan §6.4)';

export const FUSION_PARAMS = defineParams('fusion', {
  associationRadiusM: {
    value: 200,
    unit: 'm',
    description: 'A report joins an open hazard when its chainage is within this distance of [tail, head].',
    range: [20, 2000],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'About 25 car lengths: covers GPS error (5-10 m) and a queue growing between reports, without merging separate incidents a few hundred metres apart.',
    },
  },
  associationMaxAgeS: {
    value: 180,
    unit: 's',
    description: 'A report joins a hazard only if the hazard had a report within this many seconds.',
    range: [10, 3600],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Equal to the decay time constant: older hazards have lost most of their evidence.',
    },
  },
  decayTauS: {
    value: 180,
    unit: 's',
    description: 'Time constant of the exponential decay of each piece of evidence in log-odds.',
    range: [10, 3600],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Three minutes: a stopped queue in fog typically persists for minutes; evidence older than ~10 min (e^-3.3) is nearly gone.',
    },
  },
  priorLogOdds: {
    value: 0,
    unit: '1',
    description: 'Log-odds added before any evidence (0 = no prior, as in the plan formula).',
    range: [-5, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Kept at 0 so one phone reporting HARD_BRAKE then STOPPED (0.7 + 1.05 = 1.75, p = 0.85) confirms; candidates without support are retired by supportFloorLogOdds instead.',
    },
  },
  weightStopped: {
    value: 1.5,
    unit: '1',
    description: 'Log-odds weight of a STOPPED report.',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Strongest automatic signal: a vehicle stopped on a carriageway away from tolls.' },
  },
  weightHardBrake: {
    value: 1.0,
    unit: '1',
    description: 'Log-odds weight of a HARD_BRAKE report.',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Hard braking also happens for reasons other than a queue, so it is weaker than STOPPED.' },
  },
  weightSlowdown: {
    value: 0.6,
    unit: '1',
    description: 'Log-odds weight of a SLOWDOWN report.',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Gradual slowdowns are common in fog without any stopped vehicle.' },
  },
  weightManualFog: {
    value: 0.3,
    unit: '1',
    description: 'Log-odds weight of a manual "dense fog here" tap.',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Fog is a risk factor, not a stopped queue: small weight.' },
  },
  weightOps: {
    value: 4.0,
    unit: '1',
    description: 'Log-odds weight of an operator (control room / highway patrol) report.',
    range: [0, 10],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'A verified human report: alone it confirms (p = 0.98).' },
  },
  reliabilityPhone: {
    value: 0.7,
    unit: '1',
    description: 'Reliability multiplier of a phone report (new device, no track record).',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'New devices start below 1; MEASURED per-device reliability can replace this later.' },
  },
  reliabilityGhost: {
    value: 0.7,
    unit: '1',
    description: 'Reliability multiplier of a simulated (Ghost Fleet) report.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Same as a phone so the scale demo exercises the real fusion behaviour.' },
  },
  reliabilityTelematics: {
    value: 0.9,
    unit: '1',
    description: 'Reliability multiplier of a fleet telematics unit report.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Fixed mounting and CAN-bus speed: more reliable than a loose phone.' },
  },
  reliabilityOps: {
    value: 1,
    unit: '1',
    description: 'Reliability multiplier of an operator report.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Operators are trusted.' },
  },
  confirmProbability: {
    value: 0.8,
    unit: '1',
    description: 'CANDIDATE becomes CONFIRMED when p = sigmoid(L) exceeds this.',
    range: [0.5, 0.99],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §3.4: confirmed above 0.8.' },
  },
  clearingProbability: {
    value: 0.6,
    unit: '1',
    description: 'CONFIRMED/GROWING becomes CLEARING when p falls below this even without clearing evidence (hysteresis below the confirm threshold).',
    range: [0.2, 0.99],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'A gap between 0.6 and 0.8 stops a hazard flapping between CONFIRMED and CLEARING.' },
  },
  clearedProbability: {
    value: 0.2,
    unit: '1',
    description: 'A hazard is CLEARED when p falls below this.',
    range: [0.01, 0.5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §3.4: cleared below 0.2.' },
  },
  supportFloorLogOdds: {
    value: 0.25,
    unit: '1',
    description: 'A hazard is CLEARED when its decayed positive evidence falls below this ("decays without support").',
    range: [0, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'One phone STOPPED report (1.05) decays to 0.25 after 180 s x ln(4.2) = 258 s; stopped members seen in telemetry refresh their evidence, so a standing queue never decays away.',
    },
  },
  growingTailSpeedMps: {
    value: 0.5,
    unit: 'm/s',
    description: 'CONFIRMED becomes GROWING when the tail moves upstream faster than this.',
    range: [0, 5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Above GPS jitter of a stationary tail (a few metres over 60 s).' },
  },
  tailWindowS: {
    value: 60,
    unit: 's',
    description: 'Tail positions within this window feed the least-squares tail speed.',
    range: [10, 600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.4: last 60 s.' },
  },
  tailMinPoints: {
    value: 3,
    unit: '1',
    description: 'Minimum number of tail positions for a tail speed estimate (else 0).',
    range: [2, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.4: at least 3 points so one outlier cannot set the slope alone.' },
  },
  tailSpeedMinMps: {
    value: -8,
    unit: 'm/s',
    description: 'Lower clamp of the tail speed (fastest upstream growth believed).',
    range: [-20, 0],
    provenance: {
      kind: 'PHYSICS',
      ref: 'LWR theory: backward shock speed of a jam is bounded by the congested wave speed (~-5 to -6 m/s at jam density); -8 m/s leaves margin',
    },
  },
  passSpeedMps: {
    value: 11,
    unit: 'm/s',
    description: 'A vehicle crossing a hazard head faster than this is evidence the road is open.',
    range: [3, 40],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: '40 km/h: same as the detector arming speed; nobody passes a blocked carriageway that fast.' },
  },
  weightPass: {
    value: -1.2,
    unit: '1',
    description: 'Log-odds added by each vehicle passing the hazard head at speed.',
    range: [-10, 0],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.4. Each passing vehicle counts once per hazard.' },
  },
  weightReporterMoving: {
    value: -0.8,
    unit: '1',
    description: 'Log-odds added when a vehicle that reported the hazard is moving again.',
    range: [-10, 0],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.4. Counted once per member.' },
  },
  memberMovingSpeedMps: {
    value: 2,
    unit: 'm/s',
    description: 'A member seen faster than this has left the hazard ("moving again").',
    range: [0.5, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: '7 km/h: above GPS jitter at standstill (0.1-0.5 m/s) and the stop threshold (1 m/s). MEASURED on the 18 Dec field walk: with 5 m/s, walking reporters (1.3-1.7 m/s) never left and the hazard stayed CONFIRMED for 9 min.',
    },
  },
  memberLeaveRadiusM: {
    value: 30,
    unit: 'm',
    description: 'A member seen further than this from its own stop point has left the hazard, whatever its speed.',
    range: [5, 500],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Three times the phone GPS error (5-10 m); a vehicle that rolled 30 m is no longer where it reported. Catches slow walking/creeping that never crosses memberMovingSpeedMps.',
    },
  },
  orphanClearS: {
    value: 60,
    unit: 's',
    description: 'Once a member has left and no stopped member remains, the hazard is CLEARED after this long.',
    range: [0, 1200],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Nobody is known to be stopped there any more; 60 s leaves time for a late STOPPED report from another vehicle to keep it open.',
    },
  },
  candidateTauS: {
    value: 60,
    unit: 's',
    description: 'Decay time constant for a CANDIDATE with a single reporter (CONFIRMED and multi-reporter hazards use decayTauS).',
    range: [10, 3600],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'An unconfirmed single report should not outlive its context: one STOPPED report now clears after 60 s x ln 4.2 = 86 s instead of 258 s. MEASURED need: on 18 Dec a single-report CANDIDATE from one take lingered ~5 min into the next. A reporter still seen stopped refreshes it.',
    },
  },
  memberStoppedSpeedMps: {
    value: 1,
    unit: 'm/s',
    description: 'A member seen slower than this is still stopped: its STOPPED evidence is refreshed.',
    range: [0, 5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Same as the detector stop threshold (detect.stopSpeedMps).' },
  },
  hardTtlS: {
    value: 1200,
    unit: 's',
    description: 'A hazard with no new report for this long is CLEARED regardless of confidence; also the message expiry.',
    range: [60, 7200],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Plan §6.4: hard TTL 20 min, so nothing stale can linger on drivers phones.' },
  },
  clearedRetentionS: {
    value: 30,
    unit: 's',
    description: 'CLEARED hazards stay in state (and in band snapshots) this long so clients see the transition.',
    range: [0, 600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Long enough for several publishes; short enough to keep snapshots small.' },
  },
  vacatedRetentionS: {
    value: 120,
    unit: 's',
    description: 'A band that lost its last hazard is published empty for this long (clears the retained topic).',
    range: [0, 3600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Republishing an empty retained message is idempotent; 2 min covers a missed publish.' },
  },
  dedupeRetentionS: {
    value: 3600,
    unit: 's',
    description: 'Seen eventIds are remembered this long for dedupe.',
    range: [60, 86400],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Longer than hardTtlS so a replayed report can never revive a hazard.' },
  },
  maxReportAgeS: {
    value: 300,
    unit: 's',
    description: 'Reports detected longer ago than this are ignored (late delivery, stale retries).',
    range: [10, 3600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Evidence older than ~1.7 tau carries little weight and may describe a cleared queue.' },
  },
  maxFutureSkewS: {
    value: 30,
    unit: 's',
    description: 'Reports stamped further than this in the future are ignored (bad phone clock).',
    range: [0, 600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Phone clocks drift a few seconds; tens of seconds means a broken clock.' },
  },
  maxHazardsPerBand: {
    value: 20,
    unit: '1',
    description: 'Most hazards carried by one band snapshot (protocol limit of HazardBand).',
    range: [1, 20],
    provenance: { kind: 'ENGINEERING', ref: 'protocol HazardBand.hazards.max(20)', note: 'Keeps a retained message far below the 128 KB IoT limit.' },
  },
  confidencePublishDelta: {
    value: 0.05,
    unit: '1',
    description: 'tick() reports a hazard as changed when its confidence moved by at least this since the last change.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Avoids republishing every band on every tick for tiny decay steps.' },
  },
  minEventConf: {
    value: 0.15,
    unit: '1',
    description: 'Automatic reports (STOPPED, HARD_BRAKE, SLOWDOWN) with eventConf below this are ignored.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Rejects near-random detections (no speed drop, no braking) while keeping labelled walking-test reports (eventConf 0.17-0.28 on 18 Dec). OPS and MANUAL_FOG are human reports and exempt.',
    },
  },
  maxReportsPerMinute: {
    value: 30,
    unit: '1/min',
    description: 'Per-client report rate limit.',
    range: [1, 1000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'A detector emits at most a few events per minute; 30 only stops floods.' },
  },
  accidentMinStoppedVehicles: {
    value: 3,
    unit: '1',
    description:
      'Suspected-accident rule (incident workflow): at least this many reporting vehicles are still stopped at the same hazard (members not seen moving again).',
    range: [2, 20],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design choice (suspected-accident rule)',
      note: 'Design choice, not calibrated: one stopped vehicle is usually a breakdown or a cautious driver; three or more vehicles standing still at the same spot of a carriageway in fog is the signature of a collision or pile-up. Phones cannot sense an impact, so this only raises a SUSPECTED accident for a human to confirm.',
    },
  },
  accidentStationaryS: {
    value: 60,
    unit: 's',
    description: 'Suspected-accident rule: the hazard has existed (with its vehicles still stopped) for at least this long.',
    range: [10, 1800],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design choice (suspected-accident rule)',
      note: 'Design choice, not calibrated: fog slow-downs and short stops resolve within a minute on an access-controlled expressway; a stop that lasts longer needs attention. Known false positive: long signal phases on urban streets.',
    },
  },
  accidentAckTimeoutS: {
    value: 90,
    unit: 's',
    description:
      'After a suspected-accident email, the nodal officer has this long to acknowledge before the emergency-services dispatch request is sent automatically.',
    range: [10, 1800],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Kohra Kavach design choice (suspected-accident rule)',
      note: 'Design choice: long enough to read the email and look at the live map, short enough that a missed email does not delay help; the request goes out either way.',
    },
  },
});

export type FusionParams = ReturnType<typeof fusionParams>;

export function fusionParams(overrides: Parameters<typeof valuesOf<typeof FUSION_PARAMS>>[1] = {}) {
  return valuesOf(FUSION_PARAMS, overrides);
}

/** Test and diagnostic corridors that fusion, flow and fog never process. */
export const IGNORED_CORRIDORS: readonly string[] = Object.freeze(['smoke-test', 'diag-test']);

export function isIgnoredCorridor(corridor: string): boolean {
  return IGNORED_CORRIDORS.includes(corridor);
}
