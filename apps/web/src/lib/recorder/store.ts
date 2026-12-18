/**
 * Storage behind the flight recorder (plan §6.11). A session is a list of chunks (the unit of
 * upload, about 500 KB or 30 s), and each chunk is a list of append-only pieces (one per flush,
 * about one second of NDJSON lines). Appending never rewrites earlier data, and a piece is written
 * in the same transaction as the updated chunk and session metadata, so a crash or reload loses at
 * most the last unflushed second and never corrupts what is already stored.
 *
 * Two implementations: IndexedDB in the browser (idbStore.ts) and memory for unit tests.
 */
import type { RecordingRole } from '@kk/core/protocol';

export type SessionStatus = 'recording' | 'finished' | 'interrupted';

export interface SessionMeta {
  recordingId: string;
  sid: string;
  role: RecordingRole;
  label: string;
  corridor: string | null;
  mode: string;
  demo: boolean;
  startedMs: number;
  endedMs: number | null;
  status: SessionStatus;
  bytes: number;
  lines: number;
  /** Number of chunks created so far (seq 0..chunks-1). */
  chunks: number;
  lastWriteMs: number;
}

export interface ChunkMeta {
  recordingId: string;
  seq: number;
  bytes: number;
  lines: number;
  pieces: number;
  firstMs: number;
  lastMs: number;
  /** Sealed chunks are complete and may be uploaded. */
  sealed: boolean;
  uploaded: boolean;
  attempts: number;
  nextAttemptMs: number;
  lastError: string | null;
  sha256: string | null;
  key: string | null;
}

export interface Piece {
  recordingId: string;
  seq: number;
  piece: number;
  text: string;
}

export interface RecorderStore {
  putSession(session: SessionMeta): Promise<void>;
  getSession(recordingId: string): Promise<SessionMeta | undefined>;
  listSessions(): Promise<SessionMeta[]>;
  putChunk(chunk: ChunkMeta): Promise<void>;
  /** Chunks of a session in seq order. */
  listChunks(recordingId: string): Promise<ChunkMeta[]>;
  /** Atomically: add a piece and store the updated chunk and session metadata. */
  appendPiece(piece: Piece, chunk: ChunkMeta, session: SessionMeta): Promise<void>;
  /** Piece texts of one chunk in order. */
  readPieces(recordingId: string, seq: number): Promise<string[]>;
  deleteSession(recordingId: string): Promise<void>;
}

const clone = <T>(x: T): T => structuredClone(x);

/** In-memory store (unit tests, and the fallback when IndexedDB is unavailable). */
export class MemoryRecorderStore implements RecorderStore {
  private readonly sessions = new Map<string, SessionMeta>();
  private readonly chunks = new Map<string, ChunkMeta>();
  private readonly pieces = new Map<string, Piece>();
  /** Test hook: make the next N appendPiece calls fail. */
  failNextAppends = 0;

  async putSession(session: SessionMeta): Promise<void> {
    this.sessions.set(session.recordingId, clone(session));
  }
  async getSession(recordingId: string): Promise<SessionMeta | undefined> {
    const s = this.sessions.get(recordingId);
    return s ? clone(s) : undefined;
  }
  async listSessions(): Promise<SessionMeta[]> {
    return [...this.sessions.values()].map(clone).sort((a, b) => b.startedMs - a.startedMs);
  }
  async putChunk(chunk: ChunkMeta): Promise<void> {
    this.chunks.set(`${chunk.recordingId}/${chunk.seq}`, clone(chunk));
  }
  async listChunks(recordingId: string): Promise<ChunkMeta[]> {
    return [...this.chunks.values()]
      .filter((c) => c.recordingId === recordingId)
      .map(clone)
      .sort((a, b) => a.seq - b.seq);
  }
  async appendPiece(piece: Piece, chunk: ChunkMeta, session: SessionMeta): Promise<void> {
    if (this.failNextAppends > 0) {
      this.failNextAppends--;
      throw new Error('simulated storage failure');
    }
    this.pieces.set(`${piece.recordingId}/${piece.seq}/${piece.piece}`, clone(piece));
    await this.putChunk(chunk);
    await this.putSession(session);
  }
  async readPieces(recordingId: string, seq: number): Promise<string[]> {
    return [...this.pieces.values()]
      .filter((p) => p.recordingId === recordingId && p.seq === seq)
      .sort((a, b) => a.piece - b.piece)
      .map((p) => p.text);
  }
  async deleteSession(recordingId: string): Promise<void> {
    this.sessions.delete(recordingId);
    for (const [k, c] of this.chunks) if (c.recordingId === recordingId) this.chunks.delete(k);
    for (const [k, p] of this.pieces) if (p.recordingId === recordingId) this.pieces.delete(k);
  }
}
