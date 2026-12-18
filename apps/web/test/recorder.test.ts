import { RecordingChunkRequest, RecordingLine } from '@kk/core/protocol';
import { describe, expect, it } from 'vitest';
import {
  FlightRecorder,
  exportSessionParts,
  makeRecordingId,
  recoverSessions,
  type SessionStart,
} from '../src/lib/recorder/recorder';
import { MemoryRecorderStore } from '../src/lib/recorder/store';
import { ChunkUploader, sha256Hex } from '../src/lib/recorder/uploader';

const T0 = 1_766_000_000_000;

function start(id = '20261219-140000-lead-abcdef'): SessionStart {
  return {
    recordingId: id,
    sid: 's-test-0001',
    role: 'LEAD',
    label: 'test',
    corridor: 'test-highway-b',
    mode: 'FIELD',
    demo: true,
    header: {
      type: 'header',
      v: 1,
      recordingId: id,
      sid: 's-test-0001',
      role: 'LEAD',
      appVersion: 'test',
      userAgent: 'vitest',
      startedMs: T0,
      corridor: 'test-highway-b',
      demo: true,
    },
  };
}

const note = (i: number, tMs = T0) => ({ type: 'note', tMs, text: `line ${i} ${'x'.repeat(80)}` });

describe('flight recorder', () => {
  it('writes the header first and every line once, in order', async () => {
    const store = new MemoryRecorderStore();
    let t = T0;
    const rec = new FlightRecorder(store, { flushIntervalMs: 0, now: () => t });
    await rec.start(start());
    for (let i = 0; i < 50; i++) rec.append(note(i, (t += 10)));
    await rec.stop();
    const text = (await exportSessionParts(store, start().recordingId)).join('');
    const lines = text
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string; text?: string });
    expect(lines).toHaveLength(51);
    expect(lines[0]!.type).toBe('header');
    for (const l of lines) expect(RecordingLine.safeParse(l).success).toBe(true);
    expect(lines.slice(1).map((l) => l.text!.split(' ')[1])).toEqual(
      Array.from({ length: 50 }, (_, i) => String(i)),
    );
    const s = await store.getSession(start().recordingId);
    expect(s?.status).toBe('finished');
    expect(s?.lines).toBe(51);
  });

  it('seals chunks by size and by age; every chunk stays under the limit', async () => {
    const store = new MemoryRecorderStore();
    let t = T0;
    const sealed: number[] = [];
    const rec = new FlightRecorder(store, {
      chunkMaxBytes: 1000,
      chunkMaxAgeMs: 30_000,
      flushIntervalMs: 0,
      now: () => t,
      onSealed: (c) => sealed.push(c.seq),
    });
    await rec.start(start());
    for (let i = 0; i < 30; i++) {
      rec.append(note(i, t));
      if (i % 5 === 0) await rec.flush();
    }
    await rec.flush();
    const bySize = await store.listChunks(start().recordingId);
    expect(bySize.length).toBeGreaterThan(3);
    for (const c of bySize) expect(c.bytes).toBeLessThanOrEqual(1000);
    expect(bySize.slice(0, -1).every((c) => c.sealed)).toBe(true);

    // Age: one small line, then 31 s of silence -> tick seals it.
    const before = (await store.listChunks(start().recordingId)).length;
    t += 31_000;
    rec.tick();
    await rec.flush();
    const after = await store.listChunks(start().recordingId);
    expect(after.length).toBe(before);
    expect(after.every((c) => c.sealed)).toBe(true);
    expect(sealed.length).toBe(after.length);
    await rec.stop();
  });

  it('keeps lines through a storage failure and writes them on the next flush', async () => {
    const store = new MemoryRecorderStore();
    const errors: unknown[] = [];
    const rec = new FlightRecorder(store, { flushIntervalMs: 0, onError: (e) => errors.push(e) });
    await rec.start(start());
    rec.append(note(1));
    rec.append(note(2));
    store.failNextAppends = 1;
    await rec.flush();
    expect(errors).toHaveLength(1);
    expect(rec.pendingLines).toBe(2);
    await rec.flush();
    expect(rec.pendingLines).toBe(0);
    await rec.stop();
    const text = (await exportSessionParts(store, start().recordingId)).join('');
    expect(text.trimEnd().split('\n')).toHaveLength(3);
  });

  it('recovers a session left "recording" by a crash: sealed and marked interrupted', async () => {
    const store = new MemoryRecorderStore();
    const rec = new FlightRecorder(store, { flushIntervalMs: 0, now: () => T0 });
    await rec.start(start());
    rec.append(note(1));
    await rec.flush();
    // Simulated crash: the recorder is dropped without stop().
    const recovered = await recoverSessions(store, null, T0 + 60_000);
    expect(recovered).toEqual([start().recordingId]);
    const s = await store.getSession(start().recordingId);
    expect(s?.status).toBe('interrupted');
    expect((await store.listChunks(start().recordingId)).every((c) => c.sealed)).toBe(true);
  });

  it('makes valid recording ids', () => {
    const id = makeRecordingId('FOLLOWER', T0, () => 0.5);
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(id).toContain('-follower-');
  });
});

describe('chunk uploader', () => {
  it('sha256 matches the standard test vector', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('presigns, posts the signed fields + file, marks uploaded; retries with backoff on failure', async () => {
    const store = new MemoryRecorderStore();
    let t = T0;
    const rec = new FlightRecorder(store, { flushIntervalMs: 0, now: () => t });
    await rec.start(start());
    rec.append(note(1));
    await rec.stop();

    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let failS3 = true;
    const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, ...(init ? { init } : {}) });
      if (url.includes('/v1/recordings/')) {
        const body = RecordingChunkRequest.parse(JSON.parse(String(init?.body)));
        return new Response(
          JSON.stringify({
            url: 'https://bucket.s3.amazonaws.com/',
            fields: {
              key: `rec/${body.seq}.ndjson`,
              'Content-Type': 'application/x-ndjson',
              Policy: 'p',
            },
            key: `rec/${body.seq}.ndjson`,
            expiresMs: T0 + 300_000,
          }),
          { status: 200 },
        );
      }
      if (failS3) return new Response('nope', { status: 503 });
      return new Response(null, { status: 204 });
    };
    const up = new ChunkUploader(store, {
      apiBaseUrl: () => 'https://api.example.com/',
      fetch: fetchImpl,
      now: () => t,
      online: () => true,
      random: () => 0,
    });
    await up.pass();
    let chunks = await store.listChunks(start().recordingId);
    expect(chunks[0]!.uploaded).toBe(false);
    expect(chunks[0]!.attempts).toBe(1);
    expect(chunks[0]!.nextAttemptMs).toBeGreaterThan(t);
    expect(calls[0]!.url).toBe(
      `https://api.example.com/v1/recordings/${start().recordingId}/chunks`,
    );

    // Not due yet: nothing is sent.
    const n = calls.length;
    await up.pass();
    expect(calls.length).toBe(n);

    failS3 = false;
    t += 120_000;
    await up.pass();
    chunks = await store.listChunks(start().recordingId);
    expect(chunks[0]!.uploaded).toBe(true);
    expect(chunks[0]!.key).toBe('rec/0.ndjson');
    const s3 = calls[calls.length - 1]!;
    const form = s3.init!.body as FormData;
    expect([...form.keys()]).toEqual(['key', 'Content-Type', 'Policy', 'file']);
    const text = await (form.get('file') as Blob).text();
    expect(chunks[0]!.sha256).toBe(await sha256Hex(new TextEncoder().encode(text)));
    expect(text.startsWith('{"type":"header"')).toBe(true);
  });

  it('does nothing offline or without an API base URL', async () => {
    const store = new MemoryRecorderStore();
    const rec = new FlightRecorder(store, { flushIntervalMs: 0 });
    await rec.start(start());
    await rec.stop();
    let called = 0;
    const fetchImpl = async () => {
      called++;
      return new Response(null, { status: 500 });
    };
    await new ChunkUploader(store, { apiBaseUrl: () => null, fetch: fetchImpl }).pass();
    await new ChunkUploader(store, {
      apiBaseUrl: () => 'https://x',
      fetch: fetchImpl,
      online: () => false,
    }).pass();
    expect(called).toBe(0);
  });
});
