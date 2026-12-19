/**
 * Bulletproofing of the Drive path ("what could silently produce no alarm?"): voice clips that
 * failed to load once are fetched again, a missing urgent clip beeps instead, a suspended audio
 * context resumes, the update toast never covers or reloads a journey, the MQTT link comes back on
 * resume and while the browser says offline, and the pre-drive check speaks plain language.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioQueue } from '../src/lib/audio/AudioQueue';
import { showUpdatePrompt, useUpdateStore } from '../src/lib/pwaUpdate';
import {
  DRIVE_CHECK,
  checkSummary,
  evaluateDriveCheck,
  type DriveCheckInput,
} from '../src/live/driveCheck';

// ------------------------------------------------------------------ audio

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connect() {}
  start() {
    FakeCtx.started++;
  }
  stop() {}
}
class FakeCtx {
  static started = 0;
  static resumed = 0;
  state: 'running' | 'suspended' = 'running';
  destination = {};
  createBuffer() {
    return {};
  }
  createBufferSource() {
    return new FakeSource();
  }
  decodeAudioData() {
    return Promise.resolve({ decoded: true });
  }
  resume() {
    FakeCtx.resumed++;
    this.state = 'running';
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

const manifest = {
  v: 1,
  lang: 'en',
  clips: [
    { id: 'brake', text: 'Brake' },
    { id: 'road_clear', text: 'Road clear' },
  ],
};
const ok = (body: unknown) =>
  ({
    ok: true,
    headers: { get: () => 'application/json' },
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(8),
  }) as unknown as Response;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('AudioQueue: an alarm is never silent because of one bad moment', () => {
  beforeEach(() => {
    FakeCtx.started = 0;
    FakeCtx.resumed = 0;
    vi.stubGlobal('window', { AudioContext: FakeCtx });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a manifest that failed to load (offline) is fetched again next time', async () => {
    let online = false;
    const fetchImpl = vi.fn(async (url: string) => {
      if (!online) throw new Error('offline');
      return ok(url.endsWith('manifest.json') ? manifest : {});
    });
    const q = new AudioQueue('/voice', fetchImpl);
    await q.unlock('en');
    expect(q.status).toBe('unavailable');
    online = true;
    expect(await q.prepare('en')).toBe(true);
    expect(q.status).toBe('ready');
  });

  it('a clip that failed to load is fetched again; preload warms the alarm clips', async () => {
    let failClip = true;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('manifest.json')) return ok(manifest);
      if (failClip) throw new Error('network');
      return ok({});
    });
    const q = new AudioQueue('/voice', fetchImpl);
    await q.unlock('en');
    expect(await q.preload('en', ['brake'])).toBe(0);
    failClip = false;
    expect(await q.preload('en', ['brake', 'road_clear'])).toBe(2);
  });

  it('reports a missing urgent clip as unavailable (Drive beeps instead) and resumes a suspended context', async () => {
    const q = new AudioQueue('/voice', async (url) =>
      ok(url.endsWith('manifest.json') ? manifest : {}),
    );
    await q.unlock('en');
    const unavailable: string[] = [];
    const ctx = (q as unknown as { ctx: FakeCtx }).ctx;
    ctx.state = 'suspended';
    q.play({
      ids: ['no_such_clip'],
      lang: 'en',
      priority: 3,
      onUnavailable: (id) => unavailable.push(id),
    });
    await flush();
    await flush();
    expect(unavailable).toEqual(['no_such_clip']);
    expect(FakeCtx.resumed).toBeGreaterThanOrEqual(1);
    q.play({
      ids: ['brake'],
      lang: 'en',
      priority: 3,
      onUnavailable: (id) => unavailable.push(id),
    });
    await flush();
    await flush();
    expect(FakeCtx.started).toBeGreaterThanOrEqual(2); // unlock blip + brake
    expect(unavailable).toEqual(['no_such_clip']);
  });
});

// ------------------------------------------------------------------ update flow

describe('service-worker update during a journey', () => {
  it('no update toast while a journey runs (it would cover Stop and a tap would reload)', () => {
    expect(showUpdatePrompt(true, false)).toBe(true);
    expect(showUpdatePrompt(true, true)).toBe(false);
    expect(showUpdatePrompt(false, false)).toBe(false);
    useUpdateStore.getState().setHold(true);
    expect(useUpdateStore.getState().hold).toBe(true);
    useUpdateStore.getState().setHold(false);
  });
});

// ------------------------------------------------------------------ MQTT resume / offline poll

class FakeClient extends EventEmitter {
  connected = false;
  ended = false;
  subscribe(_t: string[], _o: unknown, cb?: (err: Error | null, granted: unknown[]) => void) {
    cb?.(null, []);
  }
  unsubscribe() {}
  publish(_t: string, _p: string, _o: unknown, cb?: (err?: Error) => void) {
    cb?.();
  }
  end() {
    if (this.ended) return;
    this.ended = true;
    this.connected = false;
    this.emit('close');
  }
}
const clients: FakeClient[] = [];
vi.mock('mqtt', () => ({
  connect: () => {
    const c = new FakeClient();
    clients.push(c);
    return c;
  },
}));
vi.mock('../src/lib/realtime/credentials', () => ({
  createGuestCredentialProvider: () => async () => ({
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'secret',
    identityId: 'ap-south-1:00000000-0000-0000-0000-000000000000',
  }),
}));
vi.mock('../src/lib/realtime/presign', () => ({
  presignIotWssUrl: async () => 'wss://example.invalid/mqtt',
}));
const { RealtimeManager, OFFLINE_POLL_MS, useRealtimeStore } =
  await import('../src/lib/realtime/manager');
const { createEventBus } = await import('../src/lib/events/bus');
const config = {
  region: 'ap-south-1',
  iotEndpoint: 'example-ats.iot.ap-south-1.amazonaws.com',
  identityPoolId: 'ap-south-1:pool',
  apiBaseUrl: 'https://api.example.invalid',
} as unknown as Parameters<InstanceType<typeof RealtimeManager>['connect']>[0];

describe('MQTT link comes back by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clients.length = 0;
    useRealtimeStore.setState({ status: 'idle', attempt: 0, lastError: null });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('while the browser says offline it keeps polling, and reconnects once it is online (missed "online" event)', async () => {
    const nav = { onLine: false };
    vi.stubGlobal('navigator', nav);
    const m = new RealtimeManager(createEventBus());
    m.connect(config);
    await vi.advanceTimersByTimeAsync(0);
    const first = clients.at(-1)!;
    first.connected = true;
    first.emit('connect');
    first.end(); // link drops while offline
    expect(useRealtimeStore.getState().status).toBe('offline');
    await vi.advanceTimersByTimeAsync(OFFLINE_POLL_MS * 2);
    expect(clients.length).toBe(1); // still offline: no pointless attempts
    nav.onLine = true; // network back, no event delivered
    await vi.advanceTimersByTimeAsync(OFFLINE_POLL_MS);
    expect(clients.length).toBe(2);
    m.disconnect();
  });

  it('resume() (page visible again / online) reconnects at once instead of waiting for a throttled backoff', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    const m = new RealtimeManager(createEventBus());
    m.connect(config);
    await vi.advanceTimersByTimeAsync(0);
    clients.at(-1)!.end(); // failed attempt -> backoff timer
    const before = clients.length;
    m.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(clients.length).toBe(before + 1);
    m.disconnect();
  });
});

// ------------------------------------------------------------------ pre-drive check

const base: DriveCheckInput = {
  done: false,
  secure: true,
  gps: { supported: true, hasFix: true, accuracyM: 6, errorCode: null },
  motion: { supported: true, events: 40, error: null },
  connectionType: 'cellular',
  online: true,
  link: { transport: 'mqtt', connected: true, rttMs: 240, lost: false },
  voicePlayed: true,
  road: { checked: true, name: 'Test Highway A' },
  battery: { level: 0.8, charging: false },
};

describe('Check before you drive (plain language, five seconds)', () => {
  const state = (i: DriveCheckInput) =>
    Object.fromEntries(evaluateDriveCheck(i, 'en').map((r) => [r.id, r.state]));

  it('all good: seven rows, green except the battery-saver reminder', () => {
    const rows = evaluateDriveCheck(base, 'en');
    expect(rows.map((r) => r.id)).toEqual([
      'gps',
      'motion',
      'internet',
      'server',
      'voice',
      'road',
      'battery',
    ]);
    expect(state(base)).toMatchObject({ gps: 'ok', internet: 'ok', server: 'ok', battery: 'info' });
    expect(checkSummary(rows)).toBe('ready');
    expect(rows.find((r) => r.id === 'gps')!.detail).toBe('Found · accurate to 6 m');
  });

  it('warns on Wi-Fi (hotspot in another vehicle), slow round trip, rough GPS, low battery', () => {
    expect(state({ ...base, connectionType: 'wifi' }).internet).toBe('warn');
    expect(
      evaluateDriveCheck({ ...base, connectionType: 'wifi' }, 'en').find(
        (r) => r.id === 'internet',
      )!.detail,
    ).toContain('own mobile data');
    expect(state({ ...base, link: { ...base.link, rttMs: DRIVE_CHECK.rttMaxMs + 1 } }).server).toBe(
      'warn',
    );
    expect(state({ ...base, gps: { ...base.gps, accuracyM: 25 } }).gps).toBe('warn');
    expect(state({ ...base, battery: { level: 0.1, charging: false } }).battery).toBe('warn');
    expect(checkSummary(evaluateDriveCheck({ ...base, connectionType: 'wifi' }, 'en'))).toBe(
      'risky',
    );
  });

  it('pending while measuring, red after five seconds without an answer', () => {
    const waiting: DriveCheckInput = {
      ...base,
      gps: { supported: true, hasFix: false, accuracyM: null, errorCode: null },
      link: { transport: 'mqtt', connected: false, rttMs: null, lost: false },
      voicePlayed: null,
      road: { checked: false, name: null },
    };
    expect(state(waiting)).toMatchObject({ gps: 'pending', server: 'pending', voice: 'pending' });
    expect(checkSummary(evaluateDriveCheck(waiting, 'en'))).toBe('running');
    const late = state({ ...waiting, done: true });
    expect(late).toMatchObject({ gps: 'bad', server: 'bad', voice: 'bad', road: 'warn' });
  });

  it('location blocked or insecure page: red with the fix in plain words; Hindi too', () => {
    const denied = evaluateDriveCheck(
      { ...base, gps: { supported: true, hasFix: false, accuracyM: null, errorCode: 1 } },
      'en',
    );
    expect(denied[0]).toMatchObject({ state: 'bad' });
    expect(denied[0]!.detail).toContain('Allow location');
    expect(evaluateDriveCheck({ ...base, secure: false }, 'en')[0]!.detail).toContain('https://');
    expect(evaluateDriveCheck(base, 'hi')[0]!.title).toContain('लोकेशन');
  });

  it('loopback test link is information, not a failure', () => {
    expect(
      state({ ...base, link: { transport: 'loopback', connected: true, rttMs: null, lost: false } })
        .server,
    ).toBe('info');
  });
});
