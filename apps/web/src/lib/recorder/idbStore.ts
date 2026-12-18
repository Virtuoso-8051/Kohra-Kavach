/**
 * IndexedDB implementation of the recorder store. Database "kk-recorder", three object stores:
 * sessions (key recordingId), chunks (key [recordingId, seq]), pieces (key [recordingId, seq, piece]).
 * Data survives reloads and crashes; the app asks for persistent storage so the browser does not
 * evict it under pressure.
 */
import type { ChunkMeta, Piece, RecorderStore, SessionMeta } from './store';

const DB_NAME = 'kk-recorder';
const DB_VERSION = 1;
const S = 'sessions';
const C = 'chunks';
const P = 'pieces';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

export function openRecorderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available'));
      return;
    }
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(S)) db.createObjectStore(S, { keyPath: 'recordingId' });
      if (!db.objectStoreNames.contains(C))
        db.createObjectStore(C, { keyPath: ['recordingId', 'seq'] });
      if (!db.objectStoreNames.contains(P))
        db.createObjectStore(P, { keyPath: ['recordingId', 'seq', 'piece'] });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('Could not open IndexedDB'));
    open.onblocked = () => reject(new Error('IndexedDB upgrade blocked by another tab'));
  });
}

export class IdbRecorderStore implements RecorderStore {
  constructor(private readonly db: IDBDatabase) {}

  async putSession(session: SessionMeta): Promise<void> {
    const tx = this.db.transaction(S, 'readwrite');
    tx.objectStore(S).put(session);
    await done(tx);
  }

  async getSession(recordingId: string): Promise<SessionMeta | undefined> {
    const tx = this.db.transaction(S, 'readonly');
    return (await req(tx.objectStore(S).get(recordingId))) as SessionMeta | undefined;
  }

  async listSessions(): Promise<SessionMeta[]> {
    const tx = this.db.transaction(S, 'readonly');
    const all = (await req(tx.objectStore(S).getAll())) as SessionMeta[];
    return all.sort((a, b) => b.startedMs - a.startedMs);
  }

  async putChunk(chunk: ChunkMeta): Promise<void> {
    const tx = this.db.transaction(C, 'readwrite');
    tx.objectStore(C).put(chunk);
    await done(tx);
  }

  async listChunks(recordingId: string): Promise<ChunkMeta[]> {
    const tx = this.db.transaction(C, 'readonly');
    const range = IDBKeyRange.bound([recordingId, 0], [recordingId, Number.MAX_SAFE_INTEGER]);
    const all = (await req(tx.objectStore(C).getAll(range))) as ChunkMeta[];
    return all.sort((a, b) => a.seq - b.seq);
  }

  async appendPiece(piece: Piece, chunk: ChunkMeta, session: SessionMeta): Promise<void> {
    const tx = this.db.transaction([P, C, S], 'readwrite');
    tx.objectStore(P).put(piece);
    tx.objectStore(C).put(chunk);
    tx.objectStore(S).put(session);
    await done(tx);
  }

  async readPieces(recordingId: string, seq: number): Promise<string[]> {
    const tx = this.db.transaction(P, 'readonly');
    const range = IDBKeyRange.bound(
      [recordingId, seq, 0],
      [recordingId, seq, Number.MAX_SAFE_INTEGER],
    );
    const all = (await req(tx.objectStore(P).getAll(range))) as Piece[];
    return all.sort((a, b) => a.piece - b.piece).map((p) => p.text);
  }

  async deleteSession(recordingId: string): Promise<void> {
    const tx = this.db.transaction([P, C, S], 'readwrite');
    tx.objectStore(S).delete(recordingId);
    tx.objectStore(C).delete(
      IDBKeyRange.bound([recordingId, 0], [recordingId, Number.MAX_SAFE_INTEGER]),
    );
    tx.objectStore(P).delete(
      IDBKeyRange.bound(
        [recordingId, 0, 0],
        [recordingId, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ),
    );
    await done(tx);
  }
}
