/**
 * Drive-mode session state. The demo feed (today) or the live pipeline (later) emits `frame` and
 * `session` events on the app bus; this store turns them into UI state. Nothing else writes it.
 */
import { create } from 'zustand';
import { startDemoPlayer, type DemoPlayer } from '../../demo/demoPlayer';
import { getDemoScenario, type DemoOutcome } from '../../demo/demoFeed';
import type { RuntimeConfig } from '@kk/core/protocol';
import { bus } from '../../lib/events/bus';
import { shutdownLive, startLive, stopLive } from '../../live/session';
import type { LiveSettings } from '../../live/settings';
import type { DriveFrame } from './types';

export type DriveStatus = 'idle' | 'running' | 'finished';

interface DriveStore {
  status: DriveStatus;
  frame: DriveFrame | null;
  outcome: DemoOutcome | null;
  /** What produced the running session's frames. */
  source: 'demo' | 'live';
}

export const useDriveStore = create<DriveStore>(() => ({
  status: 'idle',
  frame: null,
  outcome: null,
  source: 'demo',
}));

let player: DemoPlayer | null = null;
let wired = false;

/** Connects the bus to the store once (idempotent). */
export function wireDriveStore(): void {
  if (wired) return;
  wired = true;
  bus.on('frame', (e) => useDriveStore.setState({ frame: e.frame }));
}

/** Start the scripted demo drive. `speed` multiplies playback (tests and the video use > 1). */
export function startDemoDrive(speed: number): void {
  wireDriveStore();
  player?.stop();
  useDriveStore.setState({
    status: 'running',
    frame: null,
    outcome: getDemoScenario().outcome,
    source: 'demo',
  });
  player = startDemoPlayer({
    bus,
    speed,
    onFinish: () => {
      player = null;
      useDriveStore.setState({ status: 'finished' });
    },
  });
}

export function stopDemoDrive(): void {
  player?.stop();
  player = null;
  useDriveStore.setState({ status: 'idle', frame: null });
}

/** Start a live session (sensors, detection, IoT, recorder). Resolves false if it could not start. */
export async function startLiveDrive(
  settings: LiveSettings,
  config: RuntimeConfig | null,
): Promise<boolean> {
  wireDriveStore();
  player?.stop();
  player = null;
  const ok = await startLive(settings, config);
  if (ok) useDriveStore.setState({ status: 'running', frame: null, outcome: null, source: 'live' });
  return ok;
}

export async function stopLiveDrive(): Promise<void> {
  useDriveStore.setState({ status: 'idle', frame: null });
  await stopLive();
}

/** Leaving the page ends the session. */
export function resetDriveStore(): void {
  stopDemoDrive();
  void shutdownLive();
  useDriveStore.setState({ outcome: null });
}
