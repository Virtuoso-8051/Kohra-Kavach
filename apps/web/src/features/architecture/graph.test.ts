/**
 * The architecture picture must match the code. Every AWS tile names a file and the text that
 * creates its resource; these tests read infra/ and services/ and fail when the picture drifts.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MOBILE_GROUPS } from './MobileFlow';
import {
  GRID,
  buildTrack,
  cellRect,
  isOrthogonal,
  portPoint,
  roundedPath,
  routePoints,
  trackAt,
} from './geometry';
import {
  EDGES,
  LAYERS,
  NODES,
  NODE_BY_ID,
  SERVICES,
  SERVICE_COUNT,
  SERVICE_COUNT_TEXT,
  STEPS,
  TOTALS,
  ZONES,
} from './graph';
import {
  TIMELINE,
  cameraAt,
  edgeLevel,
  focusLevel,
  nodeLevel,
  stepIndexAt,
  stepLevel,
} from './playback';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const cache = new Map<string, string>();
const read = (file: string): string => {
  if (!cache.has(file)) cache.set(file, readFileSync(ROOT + file, 'utf8'));
  return cache.get(file)!;
};
const stack = (name: string) => read(`infra/lib/stacks/${name}-stack.ts`);
const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
const allStacks = () =>
  readdirSync(`${ROOT}infra/lib/stacks`)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => read(`infra/lib/stacks/${f}`))
    .join('\n');

describe('architecture graph: tiles', () => {
  it('has unique ids and one grid cell per tile', () => {
    expect(new Set(NODES.map((n) => n.id)).size).toBe(NODES.length);
    const cells = new Set<string>();
    for (const n of NODES) {
      for (let k = 0; k < (n.cell.span ?? 1); k++) {
        const key = `${n.cell.col + k},${n.cell.row}`;
        expect(cells.has(key), `two tiles in cell ${key}`).toBe(false);
        cells.add(key);
      }
      const r = cellRect(n.cell);
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(GRID.width);
      expect(r.y + r.h).toBeLessThanOrEqual(GRID.height);
    }
  });

  it('maps every AWS tile to a resource that exists in the code', () => {
    for (const n of NODES) {
      if (n.outsideCode) continue;
      expect(n.evidence.length, `${n.id} has no evidence`).toBeGreaterThan(0);
      for (const e of n.evidence) {
        expect(read(e.file).includes(e.has), `${n.id}: "${e.has}" not found in ${e.file}`).toBe(
          true,
        );
      }
    }
  });

  it('marks only AWS Budgets as set outside the code', () => {
    expect(NODES.filter((n) => n.outsideCode).map((n) => n.id)).toEqual(['budgets']);
  });

  it('gives every tile its texts, and every AWS tile a listed service', () => {
    const services = new Set(SERVICES.map((s) => s.id));
    for (const n of NODES) {
      expect(n.name.length).toBeGreaterThan(2);
      expect(n.job.length).toBeGreaterThan(5);
      expect(n.does.length).toBeGreaterThan(40);
      expect(n.why.length).toBeGreaterThan(20);
      expect(n.inputs.length).toBeGreaterThan(0);
      expect(n.outputs.length).toBeGreaterThan(0);
      expect(n.layers).toContain(n.layer);
      if (n.kind === 'aws') expect(services.has(n.service!), `${n.id} service`).toBe(true);
      else expect(n.service).toBeUndefined();
    }
  });

  it('counts services honestly: every listed service is on the board, and the headline matches', () => {
    for (const s of SERVICES) {
      expect(
        NODES.some((n) => n.service === s.id),
        `${s.id} has no tile`,
      ).toBe(true);
    }
    expect(SERVICE_COUNT).toBe(19);
    expect(SERVICE_COUNT_TEXT).toBe('Nineteen');
  });

  it('shows every tile in the phone layout exactly once', () => {
    const ids = MOBILE_GROUPS.flatMap((g) => g.nodes);
    expect([...ids].sort()).toEqual(NODES.map((n) => n.id).sort());
  });

  it('keeps zones on the grid', () => {
    for (const z of ZONES) {
      const [c0, r0, c1, r1] = z.cells;
      expect(c0).toBeLessThanOrEqual(c1);
      expect(r0).toBeLessThanOrEqual(r1);
      expect(c1).toBeLessThan(GRID.cols);
      expect(r1).toBeLessThan(GRID.rows);
    }
  });
});

describe('architecture graph: totals against infra/', () => {
  it('functions, tables, buckets, workflows, rules, routes, schedules and stacks', () => {
    const all = allStacks();
    expect(count(all, /new KkFunction\(/g)).toBe(TOTALS.functions);
    expect(count(stack('data'), /\btable\('/g)).toBe(TOTALS.tables);
    expect(
      count(stack('data'), /\bprivateBucket\('/g) +
        count(stack('pipeline'), /new Bucket\(this, 'Lake'/g),
    ).toBe(TOTALS.buckets);
    expect(count(all, /new StateMachine\(/g)).toBe(TOTALS.workflows);
    // Six rule(...) calls, one of them inside a loop over the two latency paths.
    const pipeline = stack('pipeline');
    expect(count(pipeline, /\brule\('/g) + 2 * count(pipeline, /\brule\(`/g)).toBe(TOTALS.iotRules);
    expect(pipeline).toContain("for (const path of ['FAST', 'CONFIRM'] as const)");
    expect(count(stack('api'), /\['\/v1\/[^']+', HttpMethod\./g)).toBe(TOTALS.routes);
    expect(count(pipeline, /new Schedule\(/g)).toBe(TOTALS.schedules);
    expect(count(read('infra/lib/config.ts'), /: 'Kk[A-Z][a-z]+',/g)).toBe(TOTALS.stacks);
  });

  it('uses the timings and names of the incident workflow', () => {
    const inc = stack('incidents');
    expect(inc).toContain('ACK_TIMEOUT = Duration.seconds(120)');
    expect(inc).toContain('ACCIDENT_ACK_TIMEOUT = Duration.seconds(90)');
    expect(inc).toContain('MONITOR_INTERVAL = Duration.seconds(15)');
    expect(stack('workflows')).toContain('RUNS_PER_BATCH = 100');
    expect(read('README.md')).toContain('16,800');
  });

  it('lists the MQTT topic kinds of the protocol on the hub tile', () => {
    const topics = read('packages/core/src/protocol/topics.ts');
    const hub = NODE_BY_ID.get('iot-core')!;
    for (const kind of ['rep', 'haz', 'tel', 'flow', 'fog', 'ops', 'lat']) {
      expect(topics).toContain(`/${kind}/`);
      expect(hub.job).toContain(kind);
    }
  });
});

describe('architecture graph: pipes', () => {
  it('connects existing tiles with axis-aligned routes that stay on the board', () => {
    expect(new Set(EDGES.map((e) => e.id)).size).toBe(EDGES.length);
    const layers = new Set(LAYERS.map((l) => l.id));
    for (const e of EDGES) {
      const from = NODE_BY_ID.get(e.from.node);
      const to = NODE_BY_ID.get(e.to.node);
      expect(from, `${e.id} from`).toBeDefined();
      expect(to, `${e.id} to`).toBeDefined();
      expect(layers.has(e.layer)).toBe(true);
      const pts = routePoints(
        portPoint(cellRect(from!.cell), e.from),
        e.via ?? [],
        portPoint(cellRect(to!.cell), e.to),
      );
      expect(pts.length, e.id).toBeGreaterThanOrEqual(2);
      expect(isOrthogonal(pts), `${e.id} is not axis-aligned`).toBe(true);
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(GRID.width);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(GRID.height);
      }
      expect(roundedPath(pts).startsWith('M')).toBe(true);
    }
  });

  it('never runs a pipe through a tile it does not connect', () => {
    for (const e of EDGES) {
      const pts = routePoints(
        portPoint(cellRect(NODE_BY_ID.get(e.from.node)!.cell), e.from),
        e.via ?? [],
        portPoint(cellRect(NODE_BY_ID.get(e.to.node)!.cell), e.to),
      );
      for (const n of NODES) {
        if (n.id === e.from.node || n.id === e.to.node) continue;
        const r = cellRect(n.cell);
        for (let i = 1; i < pts.length; i++) {
          const [ax, ay] = pts[i - 1]!;
          const [bx, by] = pts[i]!;
          const hit =
            Math.max(ax, bx) > r.x &&
            Math.min(ax, bx) < r.x + r.w &&
            Math.max(ay, by) > r.y &&
            Math.min(ay, by) < r.y + r.h;
          expect(hit, `${e.id} crosses ${n.id}`).toBe(false);
        }
      }
    }
  });

  it('gives every tile on the grid at least one pipe', () => {
    const linked = new Set(EDGES.flatMap((e) => [e.from.node, e.to.node]));
    for (const n of NODES) {
      if (n.cell.row >= GRID.rows) continue; // platform strip: applies to everything
      expect(linked.has(n.id), `${n.id} has no pipe`).toBe(true);
    }
  });

  it('samples a track from its first to its last point', () => {
    const track = buildTrack([
      [0, 0],
      [100, 0],
      [100, 80],
    ]);
    const p: [number, number] = [0, 0];
    trackAt(track, 0, p);
    expect(p).toEqual([0, 0]);
    trackAt(track, track.length, p);
    expect(p[0]).toBeCloseTo(100, 3);
    expect(p[1]).toBeCloseTo(80, 3);
    expect(track.length).toBeGreaterThan(160);
    expect(track.length).toBeLessThan(180);
  });
});

describe('architecture graph: the walk-through', () => {
  it('follows a stop in order: detect, report, warn, confirm, stream, incident, acknowledge, proof', () => {
    expect(STEPS.map((s) => s.id)).toEqual([
      'detect',
      'publish',
      'fanout',
      'confirm',
      'stream',
      'incident',
      'ack',
      'proof',
    ]);
  });

  it('references only tiles and pipes that exist, and lights the ends of every lit pipe', () => {
    const edges = new Map(EDGES.map((e) => [e.id, e]));
    for (const s of STEPS) {
      for (const n of s.nodes) expect(NODE_BY_ID.has(n), `${s.id}: tile ${n}`).toBe(true);
      for (const id of s.edges) {
        const e = edges.get(id);
        expect(e, `${s.id}: pipe ${id}`).toBeDefined();
        expect(s.nodes, `${s.id}: ${id} starts at an unlit tile`).toContain(e!.from.node);
        expect(s.nodes, `${s.id}: ${id} ends at an unlit tile`).toContain(e!.to.node);
      }
      expect(s.say.length).toBeGreaterThan(20);
      expect(s.caption.length).toBeGreaterThan(40);
      expect(s.dwellS).toBeGreaterThan(2);
    }
  });

  it('tells the request path through the right services', () => {
    const step = (id: string) => STEPS.find((s) => s.id === id)!;
    expect(step('publish').nodes).toEqual(
      expect.arrayContaining(['phone-ahead', 'cognito-guests', 'iot-core']),
    );
    expect(step('fanout').edges).toEqual(['fanout']);
    expect(step('confirm').nodes).toEqual(
      expect.arrayContaining(['iot-rules', 'fn-fusion', 'dynamodb']),
    );
    expect(step('incident').nodes).toEqual(
      expect.arrayContaining(['bus', 'sfn-incident', 'sns', 'officer-inbox']),
    );
    expect(step('ack').nodes).toEqual(
      expect.arrayContaining(['control-room', 'cognito-operators', 'apigw', 'sfn-incident']),
    );
    expect(step('proof').nodes).toEqual(expect.arrayContaining(['sfn-montecarlo', 'fn-sim']));
  });

  it('has a timeline that is continuous and fits the demo slot', () => {
    expect(TIMELINE.starts.length).toBe(STEPS.length);
    for (let i = 1; i < STEPS.length; i++)
      expect(TIMELINE.starts[i]).toBeCloseTo(TIMELINE.ends[i - 1]!, 6);
    expect(TIMELINE.total).toBeGreaterThan(28);
    expect(TIMELINE.total).toBeLessThan(37);
    expect(stepIndexAt(0)).toBe(-1);
    expect(stepIndexAt(TIMELINE.starts[2]! + 0.01)).toBe(2);
    expect(stepIndexAt(TIMELINE.total)).toBe(STEPS.length);
  });

  it('lights a step in its middle and nothing in the overview', () => {
    const mid = (TIMELINE.starts[3]! + TIMELINE.ends[3]!) / 2;
    expect(stepLevel(3, mid)).toBe(1);
    expect(nodeLevel('fn-fusion', mid)).toBe(1);
    expect(edgeLevel('rules-fusion', mid)).toBe(1);
    expect(nodeLevel('sns', mid)).toBe(0);
    expect(focusLevel(0)).toBe(0);
    expect(focusLevel(mid)).toBe(1);
    expect(focusLevel(TIMELINE.total)).toBe(0);
    expect(nodeLevel('fn-fusion', 0)).toBe(0);
  });

  it('moves the camera smoothly and returns to the overview', () => {
    expect(cameraAt(0).zoom).toBe(1);
    expect(cameraAt(TIMELINE.total).zoom).toBeCloseTo(1, 6);
    let prev = cameraAt(0);
    for (let t = 1 / 60; t <= TIMELINE.total; t += 1 / 60) {
      const c = cameraAt(t);
      expect(Math.abs(c.x - prev.x)).toBeLessThan(40);
      expect(Math.abs(c.y - prev.y)).toBeLessThan(40);
      expect(Math.abs(c.zoom - prev.zoom)).toBeLessThan(0.03);
      expect(c.zoom).toBeGreaterThanOrEqual(1);
      prev = c;
    }
  });
});
