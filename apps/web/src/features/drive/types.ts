/**
 * The props contract of Drive mode. Any alert source (today the scripted demo feed, later the core
 * alert evaluation fed by live sensors and IoT Core) produces these shapes; the UI renders them.
 */
import type { AlertExplanation } from '@kk/core/alert';
import type { AlertLevel, FogCategory, HazardKind, HazardStatus } from '@kk/core/protocol';

/** Which rule of plan §6.3 produced the target level. */
export type AlertRule =
  | 'NO_HAZARD'
  | 'BEYOND_RANGE'
  | 'ADVISORY_RANGE'
  | 'WARNING_TIME'
  | 'WARNING_DISTANCE'
  | 'CRITICAL_DISTANCE';

export interface AlertHazardView {
  hazardId: string;
  kind: HazardKind;
  status: HazardStatus;
  confidence: number;
  vehicles: number;
  tailChainageM: number;
  /** Tail speed along the carriageway, <= 0 when the queue grows towards the driver. */
  tailSpeedMps: number;
  /** Session time (s) when the hazard was first received. */
  firstSeenS: number;
  /** FAST = the raw report from the stopping vehicle; CONFIRM = fused by the backend. */
  path: 'FAST' | 'CONFIRM';
}

/** Effective parameter values used for this alert (from the registry, or a labelled override). */
export interface AlertParamsView {
  reactionTimeS: number;
  decelComfortMps2: number;
  decelEmergencyMps2: number;
  decelSafeSpeedMps2: number;
  advisoryRangeM: number;
  warningHorizonS: number;
  warningMarginM: number;
  criticalMarginM: number;
  deescalateHoldS: number;
  countdownMarksM: readonly number[];
}

export interface AlertView {
  /** Level shown to the driver (after hysteresis). */
  level: AlertLevel;
  /** Level the rules ask for right now (before hysteresis). */
  targetLevel: AlertLevel;
  rule: AlertRule;
  /** While de-escalating: seconds until the lower level is shown. */
  holdRemainingS: number | null;
  hazard: AlertHazardView | null;
  // Inputs
  speedMps: number;
  gapM: number | null;
  tailSpeedMps: number;
  visibilityM: number;
  // Derived (Infinity when not closing in)
  timeToTailS: number;
  effectiveDistanceM: number;
  stopComfortM: number;
  stopEmergencyM: number;
  safeSpeedMps: number;
  params: AlertParamsView;
  /** Formulas, inputs, thresholds and rule checks from core (null without a hazard ahead). */
  explanation: AlertExplanation | null;
  source: 'DEMO' | 'LIVE';
}

export interface DriveFrame {
  /** Session time (ms since the drive started; scripted time in demo mode). */
  tMs: number;
  /** Demo story phase, for labels and tests. */
  phase: string;
  /** >1 while the demo fast-forwards (shown as a time-lapse badge). */
  playbackRate: number;
  speedMps: number;
  accelMps2: number;
  chainageM: number;
  corridorName: string;
  visibilityM: number;
  fogCategory: FogCategory;
  fogSource: 'DEMO' | 'METAR' | 'MODEL' | 'CROWD' | 'OPS' | 'UNKNOWN';
  safeSpeedMps: number;
  /** Position used for the sunset calculation. */
  location: { lat: number; lon: number };
  alert: AlertView;
}
