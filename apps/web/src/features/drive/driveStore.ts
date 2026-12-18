/**
 * Drive-mode session state. The demo feed (today) or the live pipeline (later) emits `frame` and
 * `session` events on the app bus; this store turns them into UI state. Nothing else writes it.
 */
import { create } from 'zustand';
import { startDemoPlayer, type DemoPlayer } from '../../demo/demoPlayer';
import { getDemoScenario, type DemoOutcome } from '../../demo/demoFeed';
import { bus } from '../../lib/events/bus';
import type { DriveFrame } from './types';

export type DriveStatus = 'idle' | 'running' | 'finished';

interface DriveStore {
  status: DriveStatus;
  frame: DriveFrame | null;
  outcome: DemoOutcome | null;
}

export const useDriveStore = create<DriveStore>(() => ({
  status: 'idle',
  frame: null,
  outcome: null,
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
  useDriveStore.setState({ status: 'running', frame: null, outcome: getDemoScenario().outcome });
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

/** Leaving the page ends the session. */
export function resetDriveStore(): void {
  stopDemoDrive();
  useDriveStore.setState({ outcome: null });
}
