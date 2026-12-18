/** Starts the simulation worker for the current settings and collects both recordings. */
import { useEffect, useRef, useState } from 'react';
import type { LabSettings, SideId, SideRecording, WorkerRequest, WorkerResponse } from './protocol';
import { createRunner } from './simRunner';

export type SimStatus = 'idle' | 'running' | 'ready' | 'error';

export interface LabSimState {
  readonly status: SimStatus;
  readonly without: SideRecording | null;
  readonly with: SideRecording | null;
  readonly error: string | null;
  /** Worker or inline fallback. */
  readonly runtime: 'worker' | 'main-thread';
  readonly elapsedMs: number | null;
  /** Increments for every finished run (lets the page restart playback). */
  readonly runCount: number;
}

const INITIAL: LabSimState = {
  status: 'idle',
  without: null,
  with: null,
  error: null,
  runtime: 'worker',
  elapsedMs: null,
  runCount: 0,
};

/** Debounce slider drags: only the last value starts a run. */
const DEBOUNCE_MS = 180;

interface Channel {
  post(request: WorkerRequest): void;
  close(): void;
  runtime: 'worker' | 'main-thread';
}

function openChannel(onMessage: (m: WorkerResponse) => void): Channel {
  if (typeof Worker === 'function') {
    try {
      const worker = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
      worker.addEventListener('message', (e: MessageEvent<WorkerResponse>) => onMessage(e.data));
      worker.addEventListener('error', (e) =>
        onMessage({
          type: 'error',
          runId: -1,
          message: e.message || 'The simulation worker failed.',
        }),
      );
      return {
        post: (r) => worker.postMessage(r),
        close: () => worker.terminate(),
        runtime: 'worker',
      };
    } catch {
      // fall through to the main-thread runner
    }
  }
  const handle = createRunner((m) => queueMicrotask(() => onMessage(m)));
  return {
    post: (r) => setTimeout(() => handle(r), 0),
    close: () => undefined,
    runtime: 'main-thread',
  };
}

export function useLabSim(settings: LabSettings): LabSimState {
  const [state, setState] = useState<LabSimState>(INITIAL);
  const channel = useRef<Channel | null>(null);
  const runId = useRef(0);
  const pending = useRef<Partial<Record<SideId, SideRecording>>>({});

  useEffect(() => {
    const ch = openChannel((m) => {
      if (m.type === 'error' && m.runId === -1) {
        setState((s) => ({ ...s, status: 'error', error: m.message }));
        return;
      }
      if (m.runId !== runId.current) return;
      if (m.type === 'side') {
        pending.current[m.recording.side] = m.recording;
      } else if (m.type === 'done') {
        const p = pending.current;
        setState((s) => ({
          status: 'ready',
          without: p.without ?? null,
          with: p.with ?? null,
          error: null,
          runtime: s.runtime,
          elapsedMs: m.elapsedMs,
          runCount: s.runCount + 1,
        }));
      } else if (m.type === 'error') {
        setState((s) => ({ ...s, status: 'error', error: m.message }));
      }
    });
    channel.current = ch;
    setState((s) => ({ ...s, runtime: ch.runtime }));
    return () => {
      ch.post({ type: 'cancel', runId: runId.current });
      ch.close();
      channel.current = null;
    };
  }, []);

  const key = JSON.stringify(settings);
  useEffect(() => {
    const timer = setTimeout(() => {
      const ch = channel.current;
      if (!ch) return;
      runId.current += 1;
      pending.current = {};
      setState((s) => ({ ...s, status: 'running', error: null }));
      ch.post({ type: 'run', runId: runId.current, settings });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key]);

  return state;
}
