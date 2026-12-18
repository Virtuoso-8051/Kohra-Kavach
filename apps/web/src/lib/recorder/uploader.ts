/**
 * Uploads sealed recorder chunks to S3 through the recordings API (plan §6.11):
 *   POST {apiBaseUrl}/v1/recordings/{recordingId}/chunks {seq, bytes, sha256} -> presigned POST
 *   POST {url} multipart (fields..., file) -> S3
 * One chunk at a time, in the background; failures back off exponentially per chunk and wait for
 * the network to come back. Never throws into the caller and never blocks the UI.
 */
import { Sha256 } from '@aws-crypto/sha256-js';
import { RecordingChunkResponse, type RecordingChunkRequest } from '@kk/core/protocol';
import { backoffDelayMs, type BackoffOptions } from '../realtime/backoff';
import type { ChunkMeta, RecorderStore } from './store';

export const UPLOAD_BACKOFF: BackoffOptions = { baseMs: 2_000, maxMs: 60_000, factor: 2 };
const CONTENT_TYPE = 'application/x-ndjson';
/** Idle re-check interval (also catches chunks sealed by crash recovery). */
const IDLE_PASS_MS = 15_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface UploaderOptions {
  /** API base URL without /v1 (from /config.json); null = not configured, nothing uploads. */
  apiBaseUrl: () => string | null;
  fetch?: FetchLike;
  now?: () => number;
  online?: () => boolean;
  onChange?: () => void;
  random?: () => number;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const h = new Sha256();
  h.update(bytes);
  const d = await h.digest();
  let out = '';
  for (const b of d) out += b.toString(16).padStart(2, '0');
  return out;
}

export class ChunkUploader {
  private readonly store: RecorderStore;
  private readonly opts: UploaderOptions;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly online: () => boolean;
  private running = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private lastErrorValue: string | null = null;
  private busy = false;

  constructor(store: RecorderStore, opts: UploaderOptions) {
    this.store = store;
    this.opts = opts;
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? (() => Date.now());
    this.online =
      opts.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  }

  get lastError(): string | null {
    return this.lastErrorValue;
  }

  get uploading(): boolean {
    return this.busy;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    this.kick();
  }

  stop(): void {
    this.started = false;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Run a pass soon (after a seal, or when the network returns). */
  kick(): void {
    if (!this.started) return;
    this.schedule(0);
  }

  private readonly onOnline = () => this.kick();

  private schedule(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        this.timer = null;
        void this.pass();
      },
      Math.max(0, delayMs),
    );
  }

  /** One pass over every pending chunk. Exposed for tests. Resolves when done. */
  async pass(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    let nextAt = Number.POSITIVE_INFINITY;
    try {
      do {
        this.again = false;
        nextAt = Math.min(nextAt, await this.uploadPending());
      } while (this.again);
    } catch (err) {
      this.lastErrorValue = err instanceof Error ? err.message : String(err);
    } finally {
      this.running = false;
      this.busy = false;
    }
    if (this.started) {
      const wait = Number.isFinite(nextAt) ? nextAt - this.now() : IDLE_PASS_MS;
      this.schedule(Math.min(IDLE_PASS_MS, Math.max(250, wait)));
    }
  }

  /** Uploads every due chunk; returns the earliest retry time of the ones that failed. */
  private async uploadPending(): Promise<number> {
    let nextAt = Number.POSITIVE_INFINITY;
    const base = this.opts.apiBaseUrl();
    if (!base || !this.online()) return nextAt;
    for (const s of await this.store.listSessions()) {
      for (const c of await this.store.listChunks(s.recordingId)) {
        if (!c.sealed || c.uploaded) continue;
        if (c.bytes === 0) {
          await this.store.putChunk({ ...c, uploaded: true });
          continue;
        }
        if (c.nextAttemptMs > this.now()) {
          nextAt = Math.min(nextAt, c.nextAttemptMs);
          continue;
        }
        if (!this.online()) return nextAt;
        const ok = await this.uploadChunk(base, c);
        if (!ok) {
          const fresh = (await this.store.listChunks(s.recordingId)).find((x) => x.seq === c.seq);
          if (fresh) nextAt = Math.min(nextAt, fresh.nextAttemptMs);
        }
      }
    }
    return nextAt;
  }

  private async uploadChunk(base: string, c: ChunkMeta): Promise<boolean> {
    this.busy = true;
    this.opts.onChange?.();
    try {
      const text = (await this.store.readPieces(c.recordingId, c.seq)).join('');
      const bytes = new TextEncoder().encode(text);
      if (bytes.length === 0) {
        await this.store.putChunk({ ...c, uploaded: true });
        return true;
      }
      const sha256 = await sha256Hex(bytes);
      const body: RecordingChunkRequest = { seq: c.seq, bytes: bytes.length, sha256 };
      const url = `${base.replace(/\/+$/, '')}/v1/recordings/${encodeURIComponent(c.recordingId)}/chunks`;
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`presign HTTP ${res.status}`);
      const post = RecordingChunkResponse.parse(await res.json());
      const form = new FormData();
      // Exactly the signed fields (S3 rejects unsigned extras), then the file last.
      for (const [k, v] of Object.entries(post.fields)) form.append(k, v);
      form.append('file', new Blob([bytes], { type: CONTENT_TYPE }), `${c.seq}.ndjson`);
      const up = await this.fetchImpl(post.url, { method: 'POST', body: form });
      if (!up.ok) throw new Error(`S3 upload HTTP ${up.status}`);
      await this.store.putChunk({
        ...c,
        uploaded: true,
        sha256,
        key: post.key,
        lastError: null,
        attempts: c.attempts + 1,
      });
      this.lastErrorValue = null;
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastErrorValue = message;
      const delay = backoffDelayMs(c.attempts, UPLOAD_BACKOFF, this.opts.random);
      await this.store
        .putChunk({
          ...c,
          attempts: c.attempts + 1,
          nextAttemptMs: this.now() + delay,
          lastError: message.slice(0, 200),
        })
        .catch(() => undefined);
      return false;
    } finally {
      this.opts.onChange?.();
    }
  }
}
