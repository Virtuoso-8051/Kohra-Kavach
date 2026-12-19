/**
 * Offline dry run of the Ghost Fleet demo through the REAL core fusion logic (no AWS): the fleet's
 * reports go through applyReport, its telemetry through the flow analyzer's detectPasses and
 * applyPassing (as the flow Lambda does), with tick() before every mutation (as mutateFusion does).
 * Prints how many hazards the queue becomes, when an incident would open and when the
 * suspected-accident rule fires. Use it before deploying a change to the fleet or the rules.
 *
 *   npx tsx tools/rehearsal/fleet-dry-run.ts [--seconds 300]
 */
import { parseArgs } from 'node:util';
import { applyPassing, applyReport, fusionParams, tick, toHazardState } from '@kk/core/fusion';
import type { FusionState } from '@kk/core/fusion';
import { detectPasses } from '@kk/core/flow';
import type { TelemetryBatch } from '@kk/core/protocol';
import { corridorById } from '../../services/src/lib/corridors.js';
import { FleetHistory, FleetSim, planFleet, sidPrefixOf, telemetryBatches, toHazardReport } from '../../services/src/lib/ghost-fleet.js';
import { assessAccident } from '../../services/src/lib/incident-model.js';
import { DEMO_SCENARIO } from '../../services/src/lib/workflows.js';

const { values } = parseArgs({ options: { seconds: { type: 'string', default: String(DEMO_SCENARIO.durationS) } } });
const seconds = Number(values.seconds);
const corridor = corridorById(DEMO_SCENARIO.corridor)!;
const cw = corridor.carriageways.find((c) => c.id === DEMO_SCENARIO.cw)!;
const plan = planFleet(DEMO_SCENARIO, corridor, cw);
const sim = new FleetSim(plan);
const history = new FleetHistory(sim.vehicleCount);
const prefix = sidPrefixOf('sc-dryrun-00000000');
const params = fusionParams();
const stepsPerS = Math.round(1 / sim.dtS);
const t0 = Date.UTC(2026, 11, 20, 0, 0, 0);
let state: FusionState = { hazards: {}, seen: {}, vacated: [] };
const window: TelemetryBatch[] = [];
let n = 0;
const newId = () => `hz_dry${String(++n).padStart(4, '0')}`;
const opened = new Map<string, number>();
const accidents = new Map<string, number>();
const outcomes: Record<string, number> = {};
let lastObs = 0;

console.log(`fleet: ${sim.vehicleCount} vehicles, ${plan.lanes} lanes, window ${Math.round(plan.offsetM)}-${Math.round(plan.offsetM + plan.roadLengthM)} m`);
history.record(sim.snapshot());
for (let s = 1; s <= seconds; s++) {
  sim.step(stepsPerS);
  const nowMs = t0 + s * 1000;
  const snap = sim.snapshot();
  for (const ev of sim.newReports()) {
    const rep = toHazardReport(plan, cw, ev, snap, history, prefix, 0, nowMs).payload;
    state = tick(state, nowMs, params).state;
    const r = applyReport(state, rep, nowMs, params, newId);
    state = r.state;
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  }
  history.record(snap);
  for (const b of telemetryBatches(plan, cw, snap, prefix, nowMs)) window.push(b.payload);
  while (window.length > 0 && window[0]!.tMs < nowMs - 30_000) window.shift();
  const heads = Object.values(state.hazards).map((h) => toHazardState(h, nowMs, params));
  if (heads.length > 0) {
    const members = new Set(Object.values(state.hazards).flatMap((h) => Object.keys(h.members)));
    const obs = detectPasses(window, heads, nowMs).filter((o) => o.tMs > lastObs && (o.type === 'pass' || members.has(o.sid)));
    lastObs = nowMs;
    state = tick(state, nowMs, params).state;
    if (obs.length > 0) state = applyPassing(state, obs, nowMs, params).state;
  }
  for (const h of Object.values(state.hazards)) {
    const hs = toHazardState(h, nowMs, params);
    if (!opened.has(h.hazardId) && (h.status === 'CONFIRMED' || h.status === 'GROWING') && hs.vehicles >= 2) opened.set(h.hazardId, s);
    if (opened.has(h.hazardId) && !accidents.has(h.hazardId) && assessAccident(h, nowMs, params).suspected) accidents.set(h.hazardId, s);
  }
  if (s % 30 === 0) {
    const live = Object.values(state.hazards).filter((h) => h.status !== 'CLEARED');
    console.log(
      `t=${s}s hazards live=${live.length} ` +
        live.map((h) => `${h.hazardId}:${h.status}:${toHazardState(h, nowMs, params).vehicles}veh@${Math.round(h.tailChainageM)}-${Math.round(h.headChainageM)}`).join(' '),
    );
  }
}
console.log('report outcomes', outcomes);
console.log('hazards created', n, 'incidents opened at s', Object.fromEntries(opened), 'suspected accidents at s', Object.fromEntries(accidents));
console.log('sim metrics', sim.metrics());
