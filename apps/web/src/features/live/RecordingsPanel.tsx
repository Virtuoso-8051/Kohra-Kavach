import { CloudUpload, Download, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  deleteRecording,
  exportRecording,
  initRecorder,
  kickUploads,
  refreshSessions,
  refreshStorage,
  useRecorderStore,
  type SessionSummary,
} from '../../lib/recorder';

const kb = (b: number) =>
  b >= 1024 * 1024
    ? `${(b / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(b / 1024))} KB`;

function uploadText(
  s: SessionSummary,
  active: boolean,
): { text: string; state: 'ok' | 'warn' | 'idle' } {
  if (active)
    return {
      text: `Recording · ${s.chunksUploaded}/${s.chunksSealed} chunks uploaded`,
      state: 'idle',
    };
  if (s.chunks === 0) return { text: 'Empty', state: 'idle' };
  if (s.chunksUploaded >= s.chunks) return { text: 'All uploaded to AWS', state: 'ok' };
  return {
    text: `${s.chunksUploaded}/${s.chunks} chunks uploaded${s.lastUploadError ? ` · ${s.lastUploadError}` : ''}`,
    state: 'warn',
  };
}

/** Past sessions with upload status, Export (.ndjson), delete, storage usage. */
export function RecordingsPanel() {
  const { sessions, activeId, storage, backend, initError, uploading, persisted } =
    useRecorderStore();
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void initRecorder().then(() => Promise.all([refreshSessions(), refreshStorage()]));
  }, []);

  return (
    <div data-testid="recordings-panel">
      <p className="text-[14px] text-d-muted" data-testid="storage-usage">
        {storage
          ? `Storage: ${kb(storage.usageB)} used of ${kb(storage.quotaB)}`
          : 'Storage: unknown'}
        {backend
          ? ` · ${backend === 'indexeddb' ? 'saved on this phone' : 'memory only (lost on reload)'}`
          : ''}
        {persisted === false ? ' · not persistent' : ''}
        {uploading ? ' · uploading…' : ''}
      </p>
      {initError && <p className="mt-1 text-[14px] text-d-critical">{initError}</p>}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => kickUploads()}
          className="inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-d-border bg-d-surface px-3 text-[15px] font-medium"
        >
          <CloudUpload className="size-5" aria-hidden /> Upload now
        </button>
      </div>
      {sessions.length === 0 ? (
        <p className="mt-4 text-[15px] text-d-muted">
          No recordings yet. A live drive records automatically.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-d-border" data-testid="recordings-list">
          {sessions.map((s) => {
            const active = s.recordingId === activeId;
            const up = uploadText(s, active);
            return (
              <li
                key={s.recordingId}
                className="py-3"
                data-recording={s.recordingId}
                data-upload={up.state}
              >
                <p className="text-[15px] font-semibold">
                  {new Date(s.startedMs).toLocaleString('en-IN', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}{' '}
                  · {s.role} · {s.label}
                </p>
                <p className="text-[13px] text-d-muted">
                  {s.status === 'interrupted' ? 'Interrupted (recovered) · ' : ''}
                  {s.lines} lines · {kb(s.bytes)} · {up.text}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    data-testid="recording-export"
                    disabled={busy === s.recordingId}
                    onClick={() => {
                      setBusy(s.recordingId);
                      void exportRecording(s.recordingId).finally(() => setBusy(null));
                    }}
                    className="inline-flex min-h-11 items-center gap-2 rounded-[4px] bg-d-btn-bg px-3 text-[15px] font-semibold text-d-btn-fg"
                  >
                    <Download className="size-5" aria-hidden /> Export
                  </button>
                  {!active && (
                    <button
                      type="button"
                      aria-label={`Delete recording ${s.recordingId}`}
                      onClick={() => {
                        if (
                          window.confirm(
                            'Delete this recording from the phone? Export it first if it is not uploaded.',
                          )
                        )
                          void deleteRecording(s.recordingId);
                      }}
                      className="inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-d-border bg-d-surface px-3 text-[15px]"
                    >
                      <Trash2 className="size-5" aria-hidden /> Delete
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
