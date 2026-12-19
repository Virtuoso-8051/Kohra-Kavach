import { readFileSync } from 'node:fs';
import { loadCorridor } from '@kk/core/geo';
import { topics, type Corridor, type Telemetry, type TelemetryBatch } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import { TRAFFIC_TUNING, TrafficWatcher } from '../src/live/traffic';
import { LoopbackBroker, LoopbackTransport } from '../src/live/transport';

const corridor: Corridor = loadCorridor(
  JSON.parse(
    readFileSync(new URL('../../../data/corridors/test-highway-b.json', import.meta.url), 'utf8'),
  ),
);
const T0 = 1_766_000_000_000;

function tel(sid: string, chainageM: number, band: number, speedMps = 8): Telemetry {
  return {
    v: 1,
    type: 'tel',
    sid,
    src: 'phone',
    corridor: 'test-highway-b',
    cw: 'sb',
    band,
    chainageM,
    lat: 25.57,
    lon: 85.12,
    speedMps,
    accelMps2: 0,
    headingDeg: 190,
    matchConf: 0.9,
    fogMode: false,
    demo: true,
    tMs: T0,
  };
}

function setup() {
  const broker = new LoopbackBroker();
  let t = T0;
  const w = new TrafficWatcher({
    corridor,
    sid: 's-me-000001',
    transport: new LoopbackTransport(broker),
    now: () => t,
  });
  return { broker, w, advance: (ms: number) => (t += ms) };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('TrafficWatcher (other vehicles for the Drive map)', () => {
  it('subscribes to my band, one behind and two ahead, and re-subscribes on band change', () => {
    const { w } = setup();
    w.follow({ cw: 'sb', band: 0 });
    expect(w.bands).toEqual([0, 1, 2]);
    w.follow({ cw: 'sb', band: 2 });
    // Clipped to the last band of the carriageway.
    const last = Math.floor(corridor.carriageways.find((c) => c.id === 'sb')!.lengthM / 2000);
    expect(w.bands.sort((a, b) => a - b)).toEqual([1, 2, 3, 4].filter((b) => b <= last));
  });

  it('keeps other vehicles (single and batch), ignores my own telemetry and bad messages', async () => {
    const { broker, w } = setup();
    w.follow({ cw: 'sb', band: 0 });
    broker.publish(topics.tel('test-highway-b', 'sb', 0), tel('s-other-0001', 500, 0), false, null);
    broker.publish(topics.tel('test-highway-b', 'sb', 0), tel('s-me-000001', 300, 0), false, null);
    broker.publish(
      topics.tel('test-highway-b', 'sb', 1),
      { ...tel('s-bad-000001', 2100, 1), speedMps: -3 },
      false,
      null,
    );
    const batch: TelemetryBatch = {
      v: 1,
      type: 'telb',
      src: 'ghost',
      corridor: 'test-highway-b',
      cw: 'sb',
      band: 1,
      demo: true,
      tMs: T0,
      vehicles: [
        { sid: 'ghost-00001', chainageM: 2500, lat: 25.56, lon: 85.12, speedMps: 0, accelMps2: 0 },
      ],
    };
    broker.publish(topics.tel('test-highway-b', 'sb', 1), batch, false, null);
    // Not subscribed: band 4 is too far ahead.
    broker.publish(topics.tel('test-highway-b', 'sb', 4), tel('s-far-000001', 8100, 4), false, null);
    await settle();
    const list = w.list(400);
    expect(list.map((v) => v.sid)).toEqual(['s-other-0001', 'ghost-00001']);
    expect(list[1]!.headingDeg).toBeNull();
  });

  it('drops vehicles that went quiet', () => {
    const { w, advance } = setup();
    w.follow({ cw: 'sb', band: 0 });
    w.onMessage(tel('s-other-0001', 500, 0));
    expect(w.list()).toHaveLength(1);
    advance(TRAFFIC_TUNING.staleMs + 1);
    expect(w.list()).toHaveLength(0);
  });

  it('stops listening when disposed', async () => {
    const { broker, w } = setup();
    w.follow({ cw: 'sb', band: 0 });
    w.dispose();
    broker.publish(topics.tel('test-highway-b', 'sb', 0), tel('s-other-0001', 500, 0), false, null);
    await settle();
    expect(w.list()).toHaveLength(0);
    expect(w.bands).toEqual([]);
  });
});
