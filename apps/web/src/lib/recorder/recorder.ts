/**
 * Flight recorder (plan §6.11): every bus event of a Drive session, header first, as NDJSON lines.
 *
 * - append() is synchronous and never throws: the UI and the alert path never wait for storage.
 * - Lines are flushed about once a second as one append-only piece (write-through; a reload loses
 *   at most the last unflushed second). A failed write keeps the lines queued and retries.
 * - Chunks (the upload unit) are sealed at ~500 KB or 30 s, and on stop.
 * - Sessions left in "recording" by a crash or reload are sealed and marked "interrupted" on the
 *   next start (recoverSessions), so nothing is lost and everything still uploads.
 */
import type { RecordingRole } from '@kk/core/protocol';
import type { ChunkMeta, RecorderStore, SessionMeta } from './store';

export const RECORDER_DEFAULTS = {
  /** Seal a chunk at about this size (the upload API accepts up to 5 MB). */
  chunkMaxBytes: 500_000,
  /** ...or when it is this old, so a crash never strands more than 30 s un-uploaded. */
  chunkMaxAgeMs: 30_000,
  flushIntervalMs: 1_000,
} as const;

export interface RecorderOptions {
  chunkMaxBytes?: number;
  chunkMaxAgeMs?: number;
  flushIntervalMs?: number;
  now?: () => number;
  /** After every persisted flush or seal (UI refresh). */
  onChange?: () => void;
  /** After a chunk is sealed (kick the uploader). */
  onSealed?: (chunk: ChunkMeta) => void;
  onError?: (err: unknown) => void;
}

export interface SessionStart {
  recordingId: string;
  sid: string;
  role: RecordingRole;
  label: string;
  corridor: string | null;
  mode: string;
  demo: boolean;
  /** The header line (RecHeader), written first. */
  header: Record<string, unknown>;
}

type Op = { kind: 'line'; text: string; bytes: number; tMs: number } | { kind: 'seal' };

const encoder = new TextEncoder();
export const utf8Bytes = (s: string): number => encoder.encode(s).length;

function newChunk(recordingId: string, seq: number, nowMs: number): ChunkMeta {
  return {
    recordingId,
    seq,
    bytes: 0,
    lines: 0,
    pieces: 0,
    firstMs: nowMs,
    lastMs: nowMs,
    sealed: false,
    uploaded: false,
    attempts: 0,
    nextAttemptMs: 0,
    lastError: null,
    sha256: null,
    key: null,
  };
}

export class FlightRecorder {
  private readonly store: RecorderStore;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly flushMs: number;
  private readonly now: () => number;
  private readonly opts: RecorderOptions;
  private session: SessionMeta | null = null;
  private chunk: ChunkMeta | null = null;
  private queue: Op[] = [];
  /** Bytes in the current (unsealed) chunk, including queued lines. */
  private logicalBytes = 0;
  private chunkStartMs = 0;
  private writing: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private failures = 0;

  constructor(store: RecorderStore, opts: RecorderOptions = {}) {
    this.store = store;
    this.opts = opts;
    this.maxBytes = opts.chunkMaxBytes ?? RECORDER_DEFAULTS.chunkMaxBytes;
    this.maxAgeMs = opts.chunkMaxAgeMs ?? RECORDER_DEFAULTS.chunkMaxAgeMs;
    this.flushMs = opts.flushIntervalMs ?? RECORDER_DEFAULTS.flushIntervalMs;
    this.now = opts.now ?? (() => Date.now());
  }

  get active(): SessionMeta | null {
    return this.session ? { ...this.session } : null;
  }

  /** Consecutive failed writes (0 = healthy). */
  get writeFailures(): number {
    return this.failures;
  }

  /** Lines accepted but not yet persisted. */
  get pendingLines(): number {
    return this.queue.filter((o) => o.kind === 'line').length;
  }

  async start(s: SessionStart): Promise<SessionMeta> {
    if (this.session) await this.stop();
    const nowMs = this.now();
    this.session = {
      recordingId: s.recordingId,
      sid: s.sid,
      role: s.role,
      label: s.label,
      corridor: s.corridor,
      mode: s.mode,
      demo: s.demo,
      startedMs: nowMs,
      endedMs: null,
      status: 'recording',
      bytes: 0,
      lines: 0,
      chunks: 0,
      lastWriteMs: nowMs,
    };
    this.chunk = null;
    this.queue = [];
    this.logicalBytes = 0;
    this.failures = 0;
    await this.store.putSession(this.session);
    this.append(s.header);
    await this.flush();
    if (this.flushMs > 0) this.timer = setInterval(() => this.tick(), this.flushMs);
    return { ...this.session };
  }

  /** Queue one line. Returns false when no session is recording or the value can't be serialised. */
  append(line: unknown): boolean {
    if (!this.session) return false;
    let text: string;
    try {
      text = `${JSON.stringify(line)}\n`;
    } catch {
      return false;
    }
    const bytes = utf8Bytes(text);
    const nowMs = this.now();
    if (
      this.logicalBytes > 0 &&
      (this.logicalBytes + bytes > this.maxBytes || nowMs - this.chunkStartMs >= this.maxAgeMs)
    ) {
      this.enqueueSeal();
    }
    if (this.logicalBytes === 0) this.chunkStartMs = nowMs;
    this.queue.push({ kind: 'line', text, bytes, tMs: nowMs });
    this.logicalBytes += bytes;
    return true;
  }

  /** Periodic work: age-based sealing and the write-through flush. */
  tick(): void {
    if (!this.session) return;
    if (this.logicalBytes > 0 && this.now() - this.chunkStartMs >= this.maxAgeMs)
      this.enqueueSeal();
    void this.flush();
  }

  /** Persist everything queued so far. Resolves after the write (errors are reported, not thrown). */
  flush(): Promise<void> {
    // The chain always resolves, so one unexpected error can never wedge later flushes.
    this.writing = this.writing
      .then(() => this.drain())
      .catch((err: unknown) => this.opts.onError?.(err));
    return this.writing;
  }

  async stop(): Promise<SessionMeta | null> {
    if (!this.session) return null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.logicalBytes > 0) this.enqueueSeal();
    await this.flush();
    // One retry for a transient failure before giving up (recovery seals the rest later).
    if (this.queue.length > 0) await this.flush();
    const s = this.session;
    const finished: SessionMeta = {
      ...s,
      status: this.queue.length > 0 ? 'interrupted' : 'finished',
      endedMs: this.now(),
    };
    this.session = null;
    this.chunk = null;
    try {
      await this.store.putSession(finished);
      this.opts.onChange?.();
    } catch (err) {
      this.opts.onError?.(err);
    }
    return finished;
  }

  private enqueueSeal(): void {
    this.queue.push({ kind: 'seal' });
    this.logicalBytes = 0;
    this.chunkStartMs = this.now();
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0 && this.session) {
      const lines: Array<Extract<Op, { kind: 'line' }>> = [];
      let seal = false;
      while (this.queue.length > 0) {
        const op = this.queue.shift()!;
        if (op.kind === 'seal') {
          seal = true;
          break;
        }
        lines.push(op);
      }
      try {
        await this.writePiece(lines, seal);
        this.failures = 0;
      } catch (err) {
        // Keep the data: put it back in order and retry on the next tick.
        this.queue.unshift(...lines, ...(seal ? [{ kind: 'seal' } as const] : []));
        this.failures++;
        this.opts.onError?.(err);
        return;
      }
    }
  }

  private async writePiece(
    lines: ReadonlyArray<Extract<Op, { kind: 'line' }>>,
    seal: boolean,
  ): Promise<void> {
    const s = this.session!;
    const nowMs = this.now();
    if (lines.length > 0) {
      const sessionBase = this.chunk ? s : { ...s, chunks: s.chunks + 1 };
      const c = this.chunk ?? newChunk(s.recordingId, s.chunks, lines[0]!.tMs);
      const bytes = lines.reduce((n, l) => n + l.bytes, 0);
      const nextChunk: ChunkMeta = {
        ...c,
        bytes: c.bytes + bytes,
        lines: c.lines + lines.length,
        pieces: c.pieces + 1,
        firstMs: c.lines === 0 ? lines[0]!.tMs : c.firstMs,
        lastMs: lines[lines.length - 1]!.tMs,
        sealed: seal,
      };
      const nextSession: SessionMeta = {
        ...sessionBase,
        bytes: s.bytes + bytes,
        lines: s.lines + lines.length,
        lastWriteMs: nowMs,
      };
      await this.store.appendPiece(
        {
          recordingId: s.recordingId,
          seq: c.seq,
          piece: c.pieces,
          text: lines.map((l) => l.text).join(''),
        },
        nextChunk,
        nextSession,
      );
      this.chunk = nextChunk;
      this.session = nextSession;
    } else if (seal && this.chunk && !this.chunk.sealed && this.chunk.bytes > 0) {
      const sealed = { ...this.chunk, sealed: true };
      await this.store.putChunk(sealed);
      this.chunk = sealed;
    }
    if (seal && this.chunk?.sealed) {
      const sealed = this.chunk;
      this.chunk = null;
      this.opts.onSealed?.(sealed);
    }
    this.opts.onChange?.();
  }
}

/**
 * Seal and mark "interrupted" every session still marked "recording" that is not `activeId` and
 * has not been written for `staleMs` (a crash or reload ended it). Returns the recovered ids.
 */
export async function recoverSessions(
  store: RecorderStore,
  activeId: string | null,
  nowMs: number,
  staleMs = 10_000,
): Promise<string[]> {
  const out: string[] = [];
  for (const s of await store.listSessions()) {
    if (s.status !== 'recording' || s.recordingId === activeId) continue;
    if (nowMs - s.lastWriteMs < staleMs) continue;
    for (const c of await store.listChunks(s.recordingId)) {
      if (!c.sealed && c.bytes > 0) await store.putChunk({ ...c, sealed: true });
    }
    await store.putSession({ ...s, status: 'interrupted', endedMs: s.lastWriteMs });
    out.push(s.recordingId);
  }
  return out;
}

/** The whole session as NDJSON parts in order (for a Blob download). */
export async function exportSessionParts(
  store: RecorderStore,
  recordingId: string,
): Promise<string[]> {
  const parts: string[] = [];
  for (const c of await store.listChunks(recordingId)) {
    parts.push(...(await store.readPieces(recordingId, c.seq)));
  }
  return parts;
}

/** Recording id: local date-time, role and a random suffix, e.g. 20261219-140512-lead-k3x9q2. */
export function makeRecordingId(
  role: RecordingRole,
  nowMs: number,
  random: () => number = Math.random,
): string {
  const d = new Date(nowMs);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const date = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  const time = `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  let suffix = '';
  for (let i = 0; i < 6; i++)
    suffix += 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(random() * 32) % 32];
  return `${date}-${time}-${role.toLowerCase()}-${suffix}`;
}
