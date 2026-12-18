/**
 * App-wide flight recorder: one IndexedDB store, one recorder, one uploader, and a small zustand
 * store for the UI (sessions with upload status, storage usage, health). The recorder taps the
 * event bus while a session records: every recordable event is written unchanged (RecordingLine),
 * `session` events become notes and UI `frame` events are skipped.
 */
import { create } from 'zustand';
import { bus, type BusEvent } from '../events/bus';
import { IdbRecorderStore, openRecorderDb } from './idbStore';
import { FlightRecorder, exportSessionParts, recoverSessions, type SessionStart } from './recorder';
import { MemoryRecorderStore, type RecorderStore, type SessionMeta } from './store';
import { ChunkUploader } from './uploader';

export { FlightRecorder, makeRecordingId } from './recorder';
export type { SessionMeta } from './store';

export interface SessionSummary extends SessionMeta {
  chunksSealed: number;
  chunksUploaded: number;
  lastUploadError: string | null;
}

export interface RecorderUiState {
  ready: boolean;
  backend: 'indexeddb' | 'memory' | null;
  initError: string | null;
  sessions: SessionSummary[];
  activeId: string | null;
  /** Result of the write/read probe used by the pre-flight check. */
  probe: 'idle' | 'ok' | 'fail';
  writeFailures: number;
  uploading: boolean;
  uploadError: string | null;
  storage: { usageB: number; quotaB: number } | null;
  persisted: boolean | null;
}

export const useRecorderStore = create<RecorderUiState>(() => ({
  ready: false,
  backend: null,
  initError: null,
  sessions: [],
  activeId: null,
  probe: 'idle',
  writeFailures: 0,
  uploading: false,
  uploadError: null,
  storage: null,
  persisted: null,
}));

let store: RecorderStore | null = null;
let recorder: FlightRecorder | null = null;
let uploader: ChunkUploader | null = null;
let initPromise: Promise<void> | null = null;
let apiBase: string | null = null;
let offTap: (() => void) | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshSessions();
  }, 400);
}

export async function refreshSessions(): Promise<void> {
  if (!store) return;
  try {
    const sessions = await store.listSessions();
    const out: SessionSummary[] = [];
    for (const s of sessions) {
      const chunks = await store.listChunks(s.recordingId);
      out.push({
        ...s,
        chunksSealed: chunks.filter((c) => c.sealed).length,
        chunksUploaded: chunks.filter((c) => c.uploaded).length,
        lastUploadError:
          chunks.find((c) => c.sealed && !c.uploaded && c.lastError)?.lastError ?? null,
      });
    }
    useRecorderStore.setState({
      sessions: out,
      activeId: recorder?.active?.recordingId ?? null,
      writeFailures: recorder?.writeFailures ?? 0,
      uploading: uploader?.uploading ?? false,
      uploadError: uploader?.lastError ?? null,
    });
  } catch (err) {
    useRecorderStore.setState({ initError: err instanceof Error ? err.message : String(err) });
  }
}

export async function refreshStorage(): Promise<void> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (est)
      useRecorderStore.setState({ storage: { usageB: est.usage ?? 0, quotaB: est.quota ?? 0 } });
  } catch {
    /* not available */
  }
}

/** Open storage (IndexedDB, else memory), recover crashed sessions, start the uploader. Idempotent. */
export function initRecorder(): Promise<void> {
  initPromise ??= (async () => {
    let backend: 'indexeddb' | 'memory' = 'indexeddb';
    try {
      store = new IdbRecorderStore(await openRecorderDb());
    } catch (err) {
      backend = 'memory';
      store = new MemoryRecorderStore();
      useRecorderStore.setState({
        initError: `IndexedDB unavailable, recording in memory only: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    const s = store;
    recorder = new FlightRecorder(s, {
      onChange: scheduleRefresh,
      onSealed: () => uploader?.kick(),
      onError: (err) => {
        console.error('[recorder] write failed', err);
        scheduleRefresh();
      },
    });
    uploader = new ChunkUploader(s, { apiBaseUrl: () => apiBase, onChange: scheduleRefresh });
    try {
      await recoverSessions(s, null, Date.now());
    } catch (err) {
      console.error('[recorder] recovery failed', err);
    }
    try {
      const persisted = (await navigator.storage?.persist?.()) ?? null;
      useRecorderStore.setState({ persisted });
    } catch {
      /* not available */
    }
    useRecorderStore.setState({ ready: true, backend });
    if (typeof window !== 'undefined') {
      const flushNow = () => void recorder?.flush();
      window.addEventListener('pagehide', flushNow);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushNow();
      });
    }
    uploader.start();
    await Promise.all([refreshSessions(), refreshStorage()]);
  })();
  return initPromise;
}

/** Enable uploads (the API base URL arrives with /config.json). */
export function setRecorderApiBase(url: string | null): void {
  apiBase = url;
  uploader?.kick();
}

/** Write a probe session-less record and read it back: proves the storage path works. */
export async function probeRecorder(): Promise<boolean> {
  await initRecorder();
  const s = store;
  if (!s) return false;
  const id = `probe-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const meta: SessionMeta = {
      recordingId: id,
      sid: 'probe-000',
      role: 'SOLO',
      label: 'probe',
      corridor: null,
      mode: 'probe',
      demo: true,
      startedMs: Date.now(),
      endedMs: Date.now(),
      status: 'finished',
      bytes: 0,
      lines: 0,
      chunks: 0,
      lastWriteMs: Date.now(),
    };
    await s.putSession(meta);
    const back = await s.getSession(id);
    await s.deleteSession(id);
    const ok = back?.recordingId === id;
    useRecorderStore.setState({ probe: ok ? 'ok' : 'fail' });
    return ok;
  } catch {
    useRecorderStore.setState({ probe: 'fail' });
    return false;
  }
}

function tap(e: BusEvent): void {
  if (!recorder) return;
  if (e.type === 'frame') return;
  if (e.type === 'session') {
    recorder.append({
      type: 'note',
      tMs: e.tMs,
      text: `session ${e.state}${e.demo ? ' (demo)' : ''}${e.detail ? `: ${e.detail}` : ''}`.slice(
        0,
        500,
      ),
    });
    return;
  }
  recorder.append(e);
}

export async function startRecording(s: SessionStart): Promise<SessionMeta> {
  await initRecorder();
  const r = recorder!;
  offTap?.();
  const meta = await r.start(s);
  offTap = bus.onAny(tap);
  useRecorderStore.setState({ activeId: meta.recordingId });
  await refreshSessions();
  return meta;
}

export async function stopRecording(): Promise<SessionMeta | null> {
  offTap?.();
  offTap = null;
  const r = recorder;
  if (!r) return null;
  const meta = await r.stop();
  useRecorderStore.setState({ activeId: null });
  uploader?.kick();
  await Promise.all([refreshSessions(), refreshStorage()]);
  return meta;
}

/** Append directly (rarely needed: the bus tap records everything during a session). */
export function recordLine(line: unknown): boolean {
  return recorder?.append(line) ?? false;
}

export async function deleteRecording(recordingId: string): Promise<void> {
  if (!store || recorder?.active?.recordingId === recordingId) return;
  await store.deleteSession(recordingId);
  await Promise.all([refreshSessions(), refreshStorage()]);
}

/** Download the whole session as one .ndjson file. */
export async function exportRecording(recordingId: string): Promise<void> {
  await initRecorder();
  if (!store) return;
  if (recorder?.active?.recordingId === recordingId) await recorder.flush();
  const parts = await exportSessionParts(store, recordingId);
  const blob = new Blob(parts, { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kohra-kavach-${recordingId}.ndjson`;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Retry uploads now (the "Upload now" button). */
export function kickUploads(): void {
  uploader?.kick();
}
