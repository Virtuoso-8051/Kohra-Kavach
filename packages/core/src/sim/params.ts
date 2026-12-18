/**
 * Traffic-simulation parameters (plan §6.7, §6.10). Every constant used by `core/sim` is declared
 * here with unit, valid range and provenance. ENGINEERING values carry a note with the reason and
 * are candidates for replacement by MEASURED values (alert latency first, from the M2 e2e test).
 */
import { kmhToMps } from '../alert/physics.js';
import { defineParams, valuesOf } from '../params/registry.js';
import type { ParamValuesOf } from '../params/registry.js';

const DESIGN = 'Kohra Kavach design';
const TREIBER_2000 =
  'Treiber, Hennecke & Helbing (2000), "Congested traffic states in empirical observations and microscopic simulations", Phys. Rev. E 62(2), 1805-1824';
const IDM_URL = 'https://en.wikipedia.org/wiki/Intelligent_driver_model';
const TREIBER_SIM = 'Treiber, traffic-simulation.de: IDM parameters for cars and trucks';
const TREIBER_SIM_URL = 'https://traffic-simulation.de/info/info_IDM.html';
const HEAVY_MIX_NOTE =
  'Research note 07 §10: about 30% heavy vehicles on Indian expressways (our assumption, labelled as such); split 22% trucks / 8% buses.';

export const SIM_PARAMS = defineParams('sim', {
  // ---------------------------------------------------------------- integration
  dtS: {
    value: 0.05,
    unit: 's',
    description: 'Simulation time step of the ballistic update.',
    range: [0.005, 0.25],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Ballistic scheme: Treiber & Kanagaraj (2015), Physica A 419, 183-195',
      note: '20 steps per simulated second: reaction times resolve to ±0.025 s and the integration error stays far below model uncertainty, while 16,800 Monte Carlo runs remain affordable.',
    },
  },
  // ---------------------------------------------------------------- IDM, all classes
  idmDelta: {
    value: 4,
    unit: '1',
    description: 'IDM acceleration exponent δ.',
    range: [1, 8],
    provenance: { kind: 'LITERATURE', ref: TREIBER_2000, url: IDM_URL },
  },
  minGapM: {
    value: 2,
    unit: 'm',
    description: 'IDM minimum bumper-to-bumper gap s0 in standing traffic.',
    range: [0.5, 5],
    provenance: { kind: 'LITERATURE', ref: TREIBER_2000, url: IDM_URL },
  },
  // ---------------------------------------------------------------- cars
  carLengthM: {
    value: 4.5,
    unit: 'm',
    description: 'Length of a passenger car.',
    range: [3, 6],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Typical Indian passenger cars are 3.6-4.8 m long; the IDM reference set uses 5 m.',
    },
  },
  carDesiredSpeedMps: {
    value: kmhToMps(100),
    unit: 'm/s',
    description: 'Clear-weather desired speed of cars (100 km/h).',
    range: [10, 45],
    provenance: {
      kind: 'REGULATION',
      ref: 'Yamuna Expressway speed limit for light vehicles, 100 km/h (YEIDA; research note 07 §10-11)',
      note: 'Drivers are assumed to want the legal limit in clear weather; fog behaviour is modelled by fogSpeedFactor.',
    },
  },
  carTimeGapS: {
    value: 1.5,
    unit: 's',
    description: 'IDM desired time gap T of cars.',
    range: [0.5, 3],
    provenance: { kind: 'LITERATURE', ref: `${TREIBER_2000}; calibrated set as tabulated on Wikipedia`, url: IDM_URL },
  },
  carAccelMps2: {
    value: 0.73,
    unit: 'm/s²',
    description: 'IDM maximum acceleration a of cars.',
    range: [0.2, 3],
    provenance: { kind: 'LITERATURE', ref: `${TREIBER_2000}; calibrated set as tabulated on Wikipedia`, url: IDM_URL },
  },
  carComfortDecelMps2: {
    value: 1.67,
    unit: 'm/s²',
    description: 'IDM comfortable deceleration b of cars.',
    range: [0.5, 4],
    provenance: { kind: 'LITERATURE', ref: `${TREIBER_2000}; calibrated set as tabulated on Wikipedia`, url: IDM_URL },
  },
  carMaxDecelMeanMps2: {
    value: 6.5,
    unit: 'm/s²',
    description: 'Mean braking capability of cars on a wet road: the hard cap on IDM braking (this is what makes crashes possible).',
    range: [3, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §6.7: b_max ~ N(6.5, 0.7) m/s²',
      note: 'ABS cars reach about 0.6-0.75 g on wet asphalt; drivers in a surprise stop average about 0.55 g (Fambro et al. 1997, NCHRP Report 400), so the cap sits a little above the typical driver. It only binds when IDM asks for more.',
    },
  },
  maxDecelSdMps2: {
    value: 0.7,
    unit: 'm/s²',
    description: 'Standard deviation of car braking capability (scaled by the class factor for other classes).',
    range: [0, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §6.7',
      note: 'Spread of tyres, brakes and road wetness between vehicles.',
    },
  },
  // ---------------------------------------------------------------- trucks
  truckShare: {
    value: 0.22,
    unit: '1',
    description: 'Share of trucks in the traffic mix.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: 'Research note 07 §10', note: HEAVY_MIX_NOTE },
  },
  truckLengthM: {
    value: 12,
    unit: 'm',
    description: 'Length of a truck.',
    range: [6, 25],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Rigid 2-3 axle trucks are 10-12 m long; tractor-trailers (up to 18 m) are not modelled separately.',
    },
  },
  truckDesiredSpeedMps: {
    value: kmhToMps(60),
    unit: 'm/s',
    description: 'Clear-weather desired speed of trucks (60 km/h).',
    range: [8, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Research note 07 §10 (India adaptation)',
      note: 'Heavy vehicles at 60 km/h on Indian expressways: our assumption; the heavy-vehicle limit is not verified.',
    },
  },
  truckTimeGapS: {
    value: 1.7,
    unit: 's',
    description: 'IDM desired time gap T of trucks.',
    range: [0.5, 4],
    provenance: { kind: 'LITERATURE', ref: TREIBER_SIM, url: TREIBER_SIM_URL },
  },
  truckAccelMps2: {
    value: 0.4,
    unit: 'm/s²',
    description: 'IDM maximum acceleration a of trucks.',
    range: [0.1, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Loaded trucks have a far lower power-to-weight ratio than cars; set to about half the car value.',
    },
  },
  truckComfortDecelMps2: {
    value: 1.1,
    unit: 'm/s²',
    description: 'IDM comfortable deceleration b of trucks.',
    range: [0.3, 4],
    provenance: {
      kind: 'ENGINEERING',
      ref: TREIBER_SIM,
      note: "Car value 1.67 scaled by the truck/car ratio 2.0/3.0 of Treiber's simulator parameters.",
    },
  },
  heavyMaxDecelFactor: {
    value: 0.7,
    unit: '1',
    description: 'Braking capability of trucks and buses relative to cars.',
    range: [0.3, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Research note 06 §A4',
      note: 'Typical values: trucks and buses about 4-5 m/s² versus 6-7 m/s² for cars (unverified; stated as an assumption).',
    },
  },
  // ---------------------------------------------------------------- buses
  busShare: {
    value: 0.08,
    unit: '1',
    description: 'Share of buses in the traffic mix.',
    range: [0, 1],
    provenance: { kind: 'ENGINEERING', ref: 'Research note 07 §10', note: HEAVY_MIX_NOTE },
  },
  busLengthM: {
    value: 12,
    unit: 'm',
    description: 'Length of an intercity bus.',
    range: [6, 20],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Standard Indian intercity buses are about 12 m long.' },
  },
  busDesiredSpeedMps: {
    value: kmhToMps(60),
    unit: 'm/s',
    description: 'Clear-weather desired speed of buses (60 km/h).',
    range: [8, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Research note 07 §10 (India adaptation)',
      note: 'Same assumption as trucks (heavy vehicles at 60 km/h); kept as its own key so it can be tuned.',
    },
  },
  busTimeGapS: {
    value: 1.7,
    unit: 's',
    description: 'IDM desired time gap T of buses.',
    range: [0.5, 4],
    provenance: { kind: 'LITERATURE', ref: `${TREIBER_SIM} (heavy-vehicle value)`, url: TREIBER_SIM_URL },
  },
  busAccelMps2: {
    value: 0.5,
    unit: 'm/s²',
    description: 'IDM maximum acceleration a of buses.',
    range: [0.1, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Between trucks (0.4) and cars (0.73): buses carry less load per kW than trucks.',
    },
  },
  busComfortDecelMps2: {
    value: 1.1,
    unit: 'm/s²',
    description: 'IDM comfortable deceleration b of buses.',
    range: [0.3, 4],
    provenance: {
      kind: 'ENGINEERING',
      ref: TREIBER_SIM,
      note: 'Same as trucks: heavy vehicles brake gently in normal driving (standing passengers).',
    },
  },
  // ---------------------------------------------------------------- two-wheelers
  twoWheelerShare: {
    value: 0,
    unit: '1',
    description: 'Share of two-wheelers in the traffic mix.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Excluded by default: lane sharing and filtering are not modelled in v1 (no lane changes).',
    },
  },
  twoWheelerLengthM: {
    value: 2,
    unit: 'm',
    description: 'Length of a two-wheeler.',
    range: [1.5, 3],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Typical motorcycle length.' },
  },
  twoWheelerDesiredSpeedMps: {
    value: kmhToMps(70),
    unit: 'm/s',
    description: 'Clear-weather desired speed of two-wheelers (70 km/h).',
    range: [8, 35],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Between heavy vehicles and cars; only used if twoWheelerShare > 0.' },
  },
  twoWheelerTimeGapS: {
    value: 1.2,
    unit: 's',
    description: 'IDM desired time gap T of two-wheelers.',
    range: [0.5, 3],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Riders follow closer than car drivers; only used if twoWheelerShare > 0.' },
  },
  twoWheelerAccelMps2: {
    value: 1.2,
    unit: 'm/s²',
    description: 'IDM maximum acceleration a of two-wheelers.',
    range: [0.2, 4],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'High power-to-weight ratio; only used if twoWheelerShare > 0.' },
  },
  twoWheelerComfortDecelMps2: {
    value: 2,
    unit: 'm/s²',
    description: 'IDM comfortable deceleration b of two-wheelers.',
    range: [0.5, 5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Only used if twoWheelerShare > 0.' },
  },
  twoWheelerMaxDecelFactor: {
    value: 0.85,
    unit: '1',
    description: 'Braking capability of two-wheelers relative to cars.',
    range: [0.3, 1.2],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Riders rarely use full braking on a wet road for fear of a fall; only used if twoWheelerShare > 0.',
    },
  },
  // ---------------------------------------------------------------- lane use and heterogeneity
  heavyLaneDecay: {
    value: 0.35,
    unit: '1',
    description: 'Keep-left lane use of heavy vehicles: their share in lane j (0 = leftmost) is proportional to decay^j.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Heavy vehicles keep to the left lane(s) on Indian expressways. With 3 lanes this gives 61% / 21% / 7% heavy. Without it, and with no overtaking in v1, every lane would be led by a 60 km/h truck.',
    },
  },
  desiredSpeedCv: {
    value: 0.1,
    unit: '1',
    description: 'Coefficient of variation of drivers’ desired speed (clear weather and fog).',
    range: [0, 0.3],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Typical spread of free-flow speeds on highways (standard deviation about 10% of the mean).',
    },
  },
  timeGapSdLn: {
    value: 0.2,
    unit: '1',
    description: 'Log-normal spread of drivers’ desired time gap around the class value.',
    range: [0, 0.6],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Treiber (traffic-simulation.de): realistic T 0.8-2 s; Broughton, Switzer & Scott (2007), Accid. Anal. Prev. 39(1), 106-116',
      note: 'Drivers differ, and in fog some close up to keep the leader in sight while others fall back.',
    },
  },
  normalTruncationSd: {
    value: 3,
    unit: '1',
    description: 'Gaussian draws are clipped at ± this many standard deviations.',
    range: [1, 6],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Keeps every sampled vehicle physical (no negative braking, no absurd speeds).' },
  },
  spacingJitter: {
    value: 0.2,
    unit: '1',
    description: 'Initial front-to-front spacings vary uniformly by ± this fraction around 1000 / density.',
    range: [0, 0.5],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Platoons and gaps exist from the start instead of a perfectly uniform lattice.' },
  },
  // ---------------------------------------------------------------- reaction time
  reactionMedianS: {
    value: 1.25,
    unit: 's',
    description: 'Median perception-brake reaction time of an unwarned driver.',
    range: [0.5, 3],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Green, M. (2000). "How long does it take to stop?" Transportation Human Factors 2(3), 195-216: about 1.25 s for unexpected but common signals',
    },
  },
  reactionSdLn: {
    value: 0.3,
    unit: '1',
    description: 'Log-normal shape σ_ln of the reaction time.',
    range: [0, 1],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Taoka, G. T. (1989). "Brake reaction times of unalerted drivers", ITE Journal 59(3): log-normal; its percentiles imply σ_ln 0.25-0.31',
    },
  },
  reactionMinS: {
    value: 0.6,
    unit: 's',
    description: 'Lower clip of the sampled reaction time.',
    range: [0.1, 2],
    provenance: { kind: 'ENGINEERING', ref: 'Research note 07 §10', note: 'Suggested clip range 0.6-2.5 s for the log-normal draw.' },
  },
  reactionMaxS: {
    value: 2.5,
    unit: 's',
    description: 'Upper clip of the sampled reaction time.',
    range: [1, 5],
    provenance: { kind: 'ENGINEERING', ref: 'Research note 07 §10', note: 'Suggested clip range 0.6-2.5 s for the log-normal draw.' },
  },
  warnedReactionMedianS: {
    value: 0.8,
    unit: 's',
    description: 'Median reaction time of a driver acting on a Kavach voice warning (each driver keeps their percentile).',
    range: [0.3, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Green (2000): fully expected events about 0.70-0.75 s; research note 07 §10 suggests 0.8 s',
      note: 'A warned driver is expecting to brake, so reacts close to the "expected event" time.',
    },
  },
  anticipationVehicles: {
    value: 3,
    unit: '1',
    description: 'Drivers react to up to this many vehicles ahead in their lane, as long as they are within visibility (multi-anticipation).',
    range: [1, 6],
    provenance: {
      kind: 'LITERATURE',
      ref: 'Treiber, Kesting & Helbing (2006), "Delays, inaccuracies and anticipation in microscopic traffic models", Physica A 360, 71-88 (Human Driver Model)',
      url: 'https://arxiv.org/abs/cond-mat/0404736',
      note: 'Anticipating several vehicles ahead is what keeps platoons crash-free despite reaction times close to the time gap. Fog removes it: at V = 50 m only the immediate leader is visible.',
    },
  },
  brakeLightAnticipation: {
    value: true,
    unit: 'bool',
    description: 'Drivers extrapolate a visible leader over their reaction delay at its seen deceleration (brake lights), not only at its seen speed.',
    provenance: {
      kind: 'LITERATURE',
      ref: 'Treiber, Kesting & Helbing (2006), Physica A 360, 71-88 (temporal anticipation in the Human Driver Model); constant-acceleration heuristic: Kesting, Treiber & Helbing (2010), Phil. Trans. R. Soc. A 368, 4585-4605',
      url: 'https://arxiv.org/abs/cond-mat/0404736',
      note: 'Calibration (CALIBRATION.md): with constant-speed extrapolation only, a delayed driver keeps believing a braking leader is faster than it is, and ordinary stop-and-go waves produced low-speed rear-end bumps even in clear weather (about 0.5 per 6 km run at 28 veh/km/lane, no trigger). Brake lights tell the follower the leader is slowing, so only deceleration is extrapolated (acceleration is not signalled). A stopped vehicle emerging from fog is unaffected: it shows no deceleration and is still reacted to only t_r after it comes into sight.',
    },
  },
  // ---------------------------------------------------------------- fog behaviour
  fogSpeedFactor: {
    value: 1.6,
    unit: '1',
    description: 'Drivers’ desired speed in fog = min(clear-weather desired speed, factor × fog safe speed v_safe(V)).',
    range: [0.5, 3],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Fontaine & McCann (2016), VTRC 17-R4; Khan & Ghasemzadeh (SHRP2 naturalistic fog study); Brooks et al. (2011), Accid. Anal. Prev. 43(3)',
      note: 'Drivers do not slow enough in fog: observed mean speeds exceeded sight-distance-safe speeds in every low-visibility condition, often by more than 20 mph (32 km/h) in the worst (VTRC 17-R4); naturalistic data show only 3-10% speed reduction. With k = 1.6 cars choose about 86 km/h at V = 50 m (32 km/h above the app safe speed of 54 km/h, matching the VTRC "more than 20 mph" observation and still a 14% cut from 100 km/h, more than the naturalistic 3-10%) and 61 km/h at V = 30 m; trucks and buses stay at their 60 km/h. Calibration: raised from 1.4 (75 km/h at V = 50 m), see CALIBRATION.md.',
    },
  },
  fogCloseUpShare: {
    value: 0.5,
    unit: '1',
    description: 'Share of drivers who close up on the vehicle ahead in fog to keep it in sight.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Broughton, Switzer & Scott (2007), "Car following decisions under three visibility conditions and two speeds tested with a driving simulator", Accid. Anal. Prev. 39(1), 106-116',
      url: 'https://trid.trb.org/View/795229',
      note: 'In 41 m simulator fog at the higher speed, drivers split into two groups: some closed up to keep the leader in sight, others fell back and lost it. Half-and-half is our reading of "split"; the exact share is not published in the abstract. Calibration: CALIBRATION.md.',
    },
  },
  fogCloseUpGapFraction: {
    value: 0.5,
    unit: '1',
    description: 'A close-up driver keeps the leader within this fraction of the visibility: time gap = min(own gap, fraction × V / fog speed).',
    range: [0.1, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Broughton, Switzer & Scott (2007), Accid. Anal. Prev. 39(1), 106-116',
      note: 'Keeps the leader comfortably visible (half the visible range). At V = 50 m and 86 km/h this is about 1.05 s; at V >= 100 m the normal time gap is already shorter, so it has no effect in light fog or clear air.',
    },
  },
  fogCloseUpMinTimeGapS: {
    value: 0.6,
    unit: 's',
    description: 'Shortest time gap a close-up driver accepts.',
    range: [0.2, 2],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Treiber (traffic-simulation.de): realistic IDM time gaps 0.8-2 s',
      url: TREIBER_SIM_URL,
      note: 'Floor just below the realistic IDM range so very dense fog (V < 30 m) does not produce bumper-to-bumper following.',
    },
  },
  heavyVehicleOcclusion: {
    value: true,
    unit: 'bool',
    description: 'Drivers cannot see past a truck or bus in their lane: multi-anticipation stops at the first heavy vehicle ahead.',
    provenance: {
      kind: 'PHYSICS',
      ref: 'Line of sight: a 3-4 m tall truck or bus body hides the lane ahead from a car driver (eye height about 1.1 m)',
      note: 'Matters mainly in light fog and clear air, where more than one vehicle ahead is within visibility.',
    },
  },
  // ---------------------------------------------------------------- Kavach behaviour
  compliance: {
    value: 0.85,
    unit: '1',
    description: 'Probability that a warned driver acts on the warning.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §6.7',
      note: 'No field data for phone-based brake warnings; 0.85 is our assumption and is varied in sensitivity runs.',
    },
  },
  alertLatencyMedianS: {
    value: 0.6,
    unit: 's',
    description: 'Median delay from a detected event to the warning reaching a driver behind (phone + network + audio).',
    range: [0, 10],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §3.2 fast-path target: network p50 < 0.3 s, p95 < 0.8 s',
      note: 'Network target plus about 0.3 s for the phone filter and audio start. To be replaced by MEASURED values from the M2 end-to-end latency test.',
    },
  },
  alertLatencySdLn: {
    value: 0.5,
    unit: '1',
    description: 'Log-normal spread of the alert latency between receivers.',
    range: [0, 1.5],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §3.2',
      note: 'Gives p95 ≈ 1.4 s, a conservative tail over the network target. To be replaced by MEASURED values.',
    },
  },
  stoppedSpeedMps: {
    value: 1,
    unit: 'm/s',
    description: 'A vehicle slower than this counts as stopped (stop reports, queue tail).',
    range: [0.1, 3],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.1 (stopped-on-carriageway rule)', note: 'Mirrors the phone stop detector.' },
  },
  stoppedHoldS: {
    value: 4,
    unit: 's',
    description: 'A vehicle must stay stopped this long before an equipped phone reports STOPPED.',
    range: [0, 30],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.1 (stopped-on-carriageway rule)', note: 'Mirrors the phone stop detector.' },
  },
  cusumKappaMps2: {
    value: 2,
    unit: 'm/s²',
    description: 'Hard-brake CUSUM allowance κ: deceleration beyond this accumulates evidence.',
    range: [0.5, 5],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §6.1 (CUSUM hard-brake detector)',
      note: 'Mirrors the phone detector. The simulator feeds it noise-free acceleration, so detection is slightly optimistic.',
    },
  },
  cusumThresholdMps: {
    value: 0.8,
    unit: 'm/s',
    description: 'Hard-brake CUSUM alarm threshold h.',
    range: [0.1, 5],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.1 (CUSUM hard-brake detector)', note: 'Mirrors the phone detector.' },
  },
  hardBrakeMinSpeedMps: {
    value: 8,
    unit: 'm/s',
    description: 'Hard-brake reports need at least this speed when the braking began.',
    range: [0, 20],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.1 (CUSUM hard-brake detector)', note: 'Mirrors the phone detector.' },
  },
  reportHardBraking: {
    value: false,
    unit: 'bool',
    description: 'Simulated phones also report hard braking (CUSUM), not only stops and crashes.',
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Off by default (conservative): IDM drivers brake harder than people when a slower vehicle emerges from the fog, so the detector would fire false alarms that slow traffic and flatter Kavach. With it off, warnings start only from stopped (after stoppedHoldS) and crashed vehicles, as in the plan brief.',
    },
  },
  hazardAssociationM: {
    value: 200,
    unit: 'm',
    description: 'A report joins an existing hazard if it lies within this distance of the hazard’s [tail, head].',
    range: [10, 2000],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.4 (fusion association rule)', note: 'Mirrors the server fusion rule.' },
  },
  suppressBrakeReportsWhenAlerted: {
    value: true,
    unit: 'bool',
    description: 'A phone that is already warning its driver about a hazard ahead does not report the driver’s own braking as a new hazard.',
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Braking in response to a known hazard is expected; re-reporting it would spawn duplicate hazards upstream. Stops and crashes are always reported.',
    },
  },
  // ---------------------------------------------------------------- outputs
  highEnergyDeltaVMps: {
    value: kmhToMps(30),
    unit: 'm/s',
    description: 'Collisions with an impact speed difference above this (30 km/h) count as high-energy.',
    range: [1, 30],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Plan §6.7; for orientation Jurewicz et al. (2016), Transportation Research Procedia 14, 4247-4256',
      note: 'About 10% MAIS3+ risk at 30 km/h for head-on and side impacts; the rear-end curve is unverified, so we report energy, not injury risk.',
    },
  },
});

export type SimParamValues = ParamValuesOf<typeof SIM_PARAMS>;
export type SimParamOverrides = Partial<SimParamValues>;

/**
 * Effective simulation parameters, optionally overridden (sensitivity runs, tests).
 * Throws on unknown keys, wrong types, out-of-range values and inconsistent combinations.
 */
export function simParams(overrides: SimParamOverrides = {}): SimParamValues {
  const p = valuesOf(SIM_PARAMS, overrides);
  if (p.truckShare + p.busShare + p.twoWheelerShare > 1 + 1e-9) {
    throw new Error('sim parameters: truckShare + busShare + twoWheelerShare must not exceed 1');
  }
  if (p.reactionMinS > p.reactionMaxS) {
    throw new Error('sim parameters: reactionMinS must not exceed reactionMaxS');
  }
  return p;
}

/** Defaults of the scenario builder (the Fog Lab sliders start here). */
export const SIM_SCENARIO_PARAMS = defineParams('sim', {
  scenarioLanes: {
    value: 3,
    unit: '1',
    description: 'Lanes per carriageway.',
    range: [1, 8],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'The Yamuna Expressway is a 6-lane road: 3 lanes per carriageway.' },
  },
  scenarioRoadLengthM: {
    value: 6000,
    unit: 'm',
    description: 'Simulated length of carriageway.',
    range: [100, 200000],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Three 2-km topic bands (plan §5.1).' },
  },
  scenarioDensityVehPerKmPerLane: {
    value: 20,
    unit: 'veh/km/lane',
    description: 'Initial traffic density.',
    range: [0, 150],
    provenance: { kind: 'ENGINEERING', ref: 'Plan §6.7 Monte Carlo grid {12, 20, 28}', note: 'Middle of the Monte Carlo grid.' },
  },
  scenarioVisibilityM: {
    value: 50,
    unit: 'm',
    description: 'Visibility (meteorological optical range).',
    range: [5, 20000],
    provenance: { kind: 'ENGINEERING', ref: 'IMD fog categories (plan §6.6)', note: 'Boundary between dense and very dense fog.' },
  },
  scenarioDurationS: {
    value: 200,
    unit: 's',
    description: 'Simulated time per run.',
    range: [0, 36000],
    provenance: {
      kind: 'ENGINEERING',
      ref: DESIGN,
      note: 'Long enough for nearly every vehicle that starts upstream of the trigger to reach the queue at fog speeds.',
    },
  },
  scenarioTriggerAtS: {
    value: 20,
    unit: 's',
    description: 'Time of the scripted emergency stop ("stalled truck in fog").',
    range: [0, 3600],
    provenance: { kind: 'ENGINEERING', ref: DESIGN, note: 'Warm-up so the initial placement relaxes into car-following first.' },
  },
  scenarioTriggerPositionFraction: {
    value: 1 / 3,
    unit: '1',
    description: 'Where the trigger vehicle is chosen, as a fraction of the road length from its upstream end.',
    range: [0, 1],
    provenance: {
      kind: 'ENGINEERING',
      ref: 'Lead brief (M1 part B)',
      note: 'Leaves one third of the road (2 km of the default 6 km) of traffic upstream to run into the queue.',
    },
  },
  scenarioTriggerLane: {
    value: 1,
    unit: '1',
    description: 'Lane of the trigger vehicle (0 = leftmost, slow lane); clamped to the last lane on narrower roads.',
    range: [0, 7],
    provenance: {
      kind: 'ENGINEERING',
      ref: `${DESIGN}; research note 06 (Mathura 16 Dec 2025: buses and cars; Nuh 15 Dec 2025: about 20 vehicles)`,
      note: 'Calibration (CALIBRATION.md): the middle lane carries mixed traffic (cars at fog speed plus trucks and buses). A stop in the left lane, with no lane changes in v1, only queues the 60 km/h heavy vehicles that keep left, which understates the risk: real fog pile-ups involve cars and buses arriving at speed. The left lane stays available through the trigger options.',
    },
  },
});

export type SimScenarioDefaults = ParamValuesOf<typeof SIM_SCENARIO_PARAMS>;
