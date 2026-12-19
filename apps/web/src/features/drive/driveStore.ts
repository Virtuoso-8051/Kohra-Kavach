/**
 * Drive-mode session state. The live pipeline emits `frame` events on the app bus; this store
 * turns them into UI state. Nothing else writes it. (Drive is always live: the scripted demo feed
 * has no UI entry since v3.)
 */
import { create } from 'zustand';
import type { RuntimeConfig } from '@kk/core/protocol';
import { bus } from '../../lib/events/bus';
import type { SessionMeta } from '../../lib/recorder';
import { shutdownLive, startLive, stopLive, type StartOptions } from '../../live/session';
import type { LiveSettings } from '../../live/settings';
import type { DriveFrame } from './types';

export type DriveStatus = 'idle' | 'running' | 'finished';

interface DriveStore {
  status: DriveStatus;
  frame: DriveFrame | null;
}

export const useDriveStore = create<DriveStore>(() => ({ status: 'idle', frame: null }));

let wired = false;

/** Connects the bus to the store once (idempotent). */
export function wireDriveStore(): void {
  if (wired) return;
  wired = true;
  bus.on('frame', (e) => {
    if (useDriveStore.getState().status === 'running') useDriveStore.setState({ frame: e.frame });
  });
}

/**
 * Start a live session (sensors, detection, IoT; the recorder only in Test mode). Resolves false if
 * it could not start.
 */
export async function startLiveDrive(
  settings: LiveSettings,
  config: RuntimeConfig | null,
  opts: StartOptions = {},
): Promise<boolean> {
  wireDriveStore();
  const ok = await startLive(settings, config, opts);
  if (ok) useDriveStore.setState({ status: 'running', frame: null });
  return ok;
}

/** End the journey; Test mode resolves with the saved recording (its chunks upload in the background). */
export async function stopLiveDrive(): Promise<SessionMeta | null> {
  useDriveStore.setState({ status: 'idle', frame: null });
  return stopLive();
}

/** Leaving the page ends the session. */
export function resetDriveStore(): void {
  useDriveStore.setState({ status: 'idle', frame: null });
  void shutdownLive();
}
