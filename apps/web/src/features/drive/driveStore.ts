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
import { sensorHub } from '../../live/sensorHub';
import type { LiveSettings } from '../../live/settings';
import { clearNavigation, useNavStore } from './nav/navStore';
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

/** Bumped when Drive is left, so a Start still in flight can tell it was cancelled. */
let generation = 0;

/**
 * Start a live session (sensors, detection, IoT; the recorder only in Test mode). Resolves false if
 * it could not start, or if the start was cancelled: `signal` aborted by the caller, or Drive left
 * (resetDriveStore) while it was in flight. A cancelled start leaves no session behind.
 */
export async function startLiveDrive(
  settings: LiveSettings,
  config: RuntimeConfig | null,
  opts: StartOptions = {},
  signal?: AbortSignal,
): Promise<boolean> {
  wireDriveStore();
  const gen = generation;
  const cancelled = () => signal?.aborted === true || gen !== generation;
  if (cancelled()) return false;
  const ok = await startLive(settings, config, opts);
  if (cancelled()) {
    if (ok) await shutdownLive();
    return false;
  }
  if (ok) useDriveStore.setState({ status: 'running', frame: null });
  return ok;
}

/**
 * End the journey; Test mode resolves with the saved recording (its chunks upload in the background).
 * GPS and motion are switched off to save battery (they start again with the next Start); they stay
 * on only while a navigation destination is still showing, which needs the position.
 */
export async function stopLiveDrive(): Promise<SessionMeta | null> {
  useDriveStore.setState({ status: 'idle', frame: null });
  const meta = await stopLive();
  if (!useNavStore.getState().destination) sensorHub.stop();
  return meta;
}

/** Leaving the page ends the session, cancels a Start in flight and forgets the navigation. */
export function resetDriveStore(): void {
  generation++;
  useDriveStore.setState({ status: 'idle', frame: null });
  clearNavigation();
  void shutdownLive();
}
