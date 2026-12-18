# Simulator calibration (core/sim)

All numbers are **SIMULATED**. Default scenario (`buildScenario`): 3 lanes, a 6 km carriageway, a truck in
the middle lane makes an emergency stop at 2 km after 20 s, the run lasts 200 s. The equipped vehicles do
the reporting, and hard-brake reports are off. Seeds are `deriveSeed(0, STREAM.monteCarloSeed, k)`,
k = 0..19, the same at every adoption level (common random numbers). The table can be regenerated with
`buildScenario` + `runSimulation` and these seeds.

## Targets

- Clear air (V >= 300 m): about zero collisions.
- Very dense fog with traffic and no Kavach: multi-vehicle pile-ups of the size reported in India,
  7 to 20 vehicles (research note 06: Mathura 16 Dec 2025, 7-8 buses + 3 cars; Nuh 15 Dec 2025,
  about 20 vehicles; Purvanchal 19 Nov 2026, 2 buses + 5 trucks).
- Kavach effect: whatever the model says, with paired seeds.

## What changed, and why

| Change | Key | Why (provenance in `params.ts`) |
|---|---|---|
| Brake-light anticipation: the delayed view of a visible leader is extrapolated at its seen deceleration, not only at its seen speed | `brakeLightAnticipation` (new, LITERATURE: HDM temporal anticipation, Treiber et al. 2006; constant-acceleration heuristic, Kesting et al. 2010) | Before: with constant-speed extrapolation, a driver kept believing a braking leader was faster than it was. Ordinary stop-and-go waves then caused low-speed bumps **in clear air**: 1.6 collisions per run at V = 300 m and 28 veh/km/lane, and some with no trigger at all. Fog crashes caused by a stopped vehicle that comes into sight are not affected, because a stopped vehicle shows no deceleration. |
| No seeing past trucks and buses | `heavyVehicleOcclusion` (new, PHYSICS: line of sight) | Multi-anticipation stops at the first heavy vehicle ahead. This matters in light fog and clear air. |
| Drivers' fog speed raised from 1.4 to 1.6 x the app safe speed | `fogSpeedFactor` | VTRC 17-R4 observed mean speeds often more than 20 mph (32 km/h) above the sight-distance-safe speed. At V = 50 m: 54 + 32 = 86 km/h, which is k = 1.6. That is still a 14% cut from 100 km/h, more than the 3-10% seen in naturalistic data, so it is a conservative choice. Trucks and buses stay at 60 km/h. |
| Fog close-up: half the drivers shorten their time gap so that the leader stays within half the visibility (floor 0.6 s) | `fogCloseUpShare`, `fogCloseUpGapFraction`, `fogCloseUpMinTimeGapS` (new, ENGINEERING after Broughton et al. 2007) | In 41 m simulator fog, drivers split: some closed up to keep the leader in sight, others fell back. The rule has no effect at V >= 100 m. |
| The default trigger lane moved from 0 (left) to 1 (middle) | `scenarioTriggerLane` | There are no lane changes in v1, so a stop in the left lane only queues the 60 km/h heavy vehicles that keep left (61% of that lane). That gave chains of only 2-3 at V = 50 m. Real pile-ups involve cars and buses arriving at speed. The left lane is still available (`trigger.lane: 0`; row below). |

Nothing else was tuned. Reaction times (Green 2000, Taoka 1989), braking, IDM sets and the traffic
mix are unchanged.

## Calibration table (20 seeds per cell; default scenario)

Column definitions: *collisions* is the mean number of collisions per run. *Max chain* is the size of
the largest group of vehicles connected by collisions (the pile-up size), given as the mean over runs
and the largest over runs. *High-energy* is the mean number of collisions with Δv > 30 km/h.

| V (m) | k (veh/km/lane) | adoption | collisions (mean) | max chain (mean) | max chain (max) | high-energy (mean) | runs with chain >= 5 |
|---|---|---|---|---|---|---|---|
| 30 | 12 | 0% | 14.70 | 10.3 | 21 | 10.60 | 19/20 |
| 30 | 12 | 30% | 7.10 | 6.2 | 12 | 5.25 | 14/20 |
| 30 | 12 | 100% | 1.40 | 2.0 | 4 | 1.10 | 0/20 |
| 30 | 20 | 0% | 19.10 | 10.0 | 19 | 12.60 | 20/20 |
| 30 | 20 | 30% | 6.80 | 5.3 | 12 | 4.35 | 11/20 |
| 30 | 20 | 100% | 1.85 | 2.6 | 4 | 1.35 | 0/20 |
| 30 | 28 | 0% | 19.70 | 6.3 | 11 | 9.50 | 17/20 |
| 30 | 28 | 30% | 5.75 | 4.1 | 7 | 2.45 | 7/20 |
| 30 | 28 | 100% | 1.50 | 2.3 | 4 | 0.35 | 0/20 |
| 40 | 12 | 0% | 9.15 | 6.2 | 15 | 6.50 | 10/20 |
| 40 | 12 | 30% | 4.50 | 4.0 | 7 | 2.95 | 7/20 |
| 40 | 12 | 100% | 1.00 | 1.6 | 3 | 0.60 | 0/20 |
| 40 | 20 | 0% | 5.85 | 3.6 | 7 | 3.05 | 5/20 |
| 40 | 20 | 30% | 2.60 | 2.8 | 7 | 1.20 | 2/20 |
| 40 | 20 | 100% | 0.75 | 1.4 | 3 | 0.45 | 0/20 |
| 40 | 28 | 0% | 1.40 | 1.8 | 4 | 0.25 | 0/20 |
| 40 | 28 | 30% | 0.60 | 0.9 | 4 | 0.15 | 0/20 |
| 40 | 28 | 100% | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 50 | 12 | 0% | 4.95 | 3.8 | 13 | 2.70 | 6/20 |
| 50 | 12 | 30% | 2.25 | 2.4 | 5 | 0.95 | 1/20 |
| 50 | 12 | 100% | 0.30 | 0.6 | 2 | 0.15 | 0/20 |
| 50 | 20 | 0% | 1.60 | 1.9 | 5 | 0.45 | 1/20 |
| 50 | 20 | 30% | 0.70 | 1.0 | 4 | 0.10 | 0/20 |
| 50 | 20 | 100% | 0.30 | 0.6 | 3 | 0.05 | 0/20 |
| 50 | 28 | 0% | 0.10 | 0.2 | 2 | 0.05 | 0/20 |
| 50 | 28 | 30% | 0.10 | 0.2 | 2 | 0.05 | 0/20 |
| 50 | 28 | 100% | 0.10 | 0.2 | 2 | 0.05 | 0/20 |
| 100 | 12 | all | 0.00 | 0.0 | 0 | 0.00 | 0/20 |
| 100 | 20 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 100 | 28 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 200 | 12 | all | 0.00 | 0.0 | 0 | 0.00 | 0/20 |
| 200 | 20 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 200 | 28 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 300 | 12 | all | 0.00 | 0.0 | 0 | 0.00 | 0/20 |
| 300 | 20 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |
| 300 | 28 | all | 0.05 | 0.1 | 2 | 0.00 | 0/20 |

"all" means the results were identical at 0%, 30% and 100% adoption. The single collision in those
rows is one seed's bump right behind the emergency-stopping truck: it happens within about 4 s of the stop and
before any report exists, so no warning system could prevent it.

Extra rows (20 seeds, no Kavach unless stated):

| Variant | V | k | collisions | max chain (mean / max) |
|---|---|---|---|---|
| Trigger in the left lane (old default), 0% | 30 | 20 | 19.70 | 10.2 / 24 |
| Trigger in the left lane, 100% | 30 | 20 | 1.20 | 1.9 / 4 |
| Trigger in the left lane, 0% | 50 | 20 | 0.40 | 0.6 / 3 |
| No trigger at all | 300 | 28 | 0.00 | 0 / 0 |
| No trigger at all | 30 | 28 | 6.80 | 1.8 / 11 |

## Reading the results

- **Visibility is the dominant factor.** At V <= 30-40 m (IMD "very dense fog", below 50 m),
  pile-ups of 7-21 vehicles are the normal outcome without Kavach, in the reported range. At
  V = 50 m, large pile-ups appear in lighter traffic (up to 13 vehicles at 12 veh/km/lane). At
  V >= 100 m the result is about zero.
- **Denser traffic is not always worse.** When almost every vehicle can see its leader (dense
  platoons), the brake-light wave slows the queue before it reaches the stopped vehicles. At
  28 veh/km/lane the flow is close to capacity and vehicles reach the queue tail at about 10 km/h.
  The pile-ups come from vehicles that reach the tail while driving free, out of sight of any leader,
  at their fog speed. At V = 30 m and 28 veh/km/lane, the close-up gaps (0.6-0.9 s) make the flow
  unstable enough to crash without any trigger: 6.8 collisions per run. We report this rather than hide
  it: it is consistent with fog pile-ups that start from a slowdown rather than a breakdown.
- **Kavach.** At V = 30 m, 30% adoption cuts collisions by 52-71% and 100% adoption by 90-92%.
  Unequipped drivers benefit indirectly, because they follow slowed equipped vehicles. Kavach does not
  prevent the first bump behind the stopping vehicle.

## The "100% adoption = 30%" observation (previous engineer)

This was not a bug in alerting. Under the old calibration (left-lane trigger, fog factor 1.4,
constant-speed extrapolation), almost every collision at V = 50 m was one of two kinds:

1. The unavoidable bump right behind the emergency-stopping truck, within about 4 s of the stop and
   before any STOPPED report (hold 4 s) or CRASH report could exist.
2. A clear-air-style stop-and-go bump that had nothing to do with the hazard.

Neither kind can be reached by a warning, so adoption made no difference. After calibration, the
avoidable chain collisions dominate, and adoption separates cleanly (table; test
`100% adoption gives fewer collisions than 0% at the same seeds (paired)`).

## Defaults kept

- `reporting: 'equipped'`: only Kavach phones report. `'all'` (every vehicle reports) is an upper
  bound.
- `reportHardBraking: false`: warnings start from STOPPED (after 4 s) and CRASH reports only. This is
  conservative: IDM brakes harder than people do when a vehicle comes out of the fog, so CUSUM
  reports would flatter Kavach.

## Caveats

- There are no lane changes, so the stopped truck blocks only its own lane, and vehicles cannot swerve
  around the stopped truck or cut out at the last moment.
- The share and gap fraction of fog close-up drivers are our reading of Broughton et al. 2007, and the
  alert latency is still an ENGINEERING value. Both should be varied in sensitivity runs. Replace the
  latency with MEASURED values from the M2 end-to-end test.
