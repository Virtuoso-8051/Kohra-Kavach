/**
 * The ONE typed event bus of a Drive session (plan §6.11).
 *
 * Every sensor sample, MQTT message (in and out), detection, alert, voice cue, clock-sync result
 * and connection change is emitted here. Recordable events have exactly the shape of the flight
 * recorder's NDJSON lines (RecordingLine in @kk/core/protocol), so the phase-2 recorder taps
 * `onAny` and writes them unchanged. Two UI-only events ride along: `session` (start/stop/finish)
 * and `frame` (the state Drive mode renders), which the recorder may summarise or skip.
 *
 * A failing subscriber is isolated: it can never stop an alert from reaching the driver.
 */
import type { RecordingLine } from '@kk/core/protocol';
import type { DriveFrame } from '../../features/drive/types';

/** Recordable events: every RecordingLine except the header (written once by the recorder). */
export type RecordableEvent = Exclude<RecordingLine, { type: 'header' }>;

export interface SessionEvent {
  type: 'session';
  tMs: number;
  state: 'start' | 'stop' | 'finish';
  demo: boolean;
  detail?: string;
}

export interface FrameEvent {
  type: 'frame';
  tMs: number;
  frame: DriveFrame;
}

export type BusEvent = RecordableEvent | SessionEvent | FrameEvent;
export type BusEventType = BusEvent['type'];
export type BusEventOf<T extends BusEventType> = Extract<BusEvent, { type: T }>;

export interface EventBus {
  emit(event: BusEvent): void;
  on<T extends BusEventType>(type: T, handler: (event: BusEventOf<T>) => void): () => void;
  /** Every event, in emission order (the flight recorder's tap). */
  onAny(handler: (event: BusEvent) => void): () => void;
}

export function createEventBus(
  onError: (err: unknown, event: BusEvent) => void = reportError,
): EventBus {
  const byType = new Map<BusEventType, Set<(event: BusEvent) => void>>();
  const any = new Set<(event: BusEvent) => void>();

  const call = (handler: (event: BusEvent) => void, event: BusEvent) => {
    try {
      handler(event);
    } catch (err) {
      onError(err, event);
    }
  };

  return {
    emit(event) {
      const handlers = byType.get(event.type);
      if (handlers) for (const h of [...handlers]) call(h, event);
      for (const h of [...any]) call(h, event);
    },
    on(type, handler) {
      const set = byType.get(type) ?? new Set<(event: BusEvent) => void>();
      byType.set(type, set);
      const wrapped = handler as (event: BusEvent) => void;
      set.add(wrapped);
      return () => {
        set.delete(wrapped);
      };
    },
    onAny(handler) {
      any.add(handler);
      return () => {
        any.delete(handler);
      };
    },
  };
}

function reportError(err: unknown, event: BusEvent): void {
  console.error(`[bus] subscriber failed on "${event.type}"`, err);
}

/** The app-wide bus. */
export const bus = createEventBus();
