/**
 * The phone's sensors for a live session: Geolocation (watchPosition, high accuracy) and
 * DeviceMotion, converted to the flight-recorder shapes. One instance app-wide; listeners get raw
 * samples, the zustand store gets throttled statistics for the pre-flight check and status chips.
 * Must be started from a user gesture (iOS asks for motion permission there).
 */
import { create } from 'zustand';
import { rateHz } from '../features/diag/sensors';
import { gpsFromPosition, motionValues, type MotionValues, type RecGpsLine } from './samples';

export interface SensorState {
  running: boolean;
  secure: boolean;
  gps: {
    supported: boolean;
    fixes: number;
    rateHz: number | null;
    accuracyM: number | null;
    speedSeen: boolean;
    headingSeen: boolean;
    last: RecGpsLine | null;
    error: string | null;
    /** GeolocationPositionError code of the last error (1 denied, 2 unavailable, 3 timeout). */
    errorCode: number | null;
  };
  motion: {
    supported: boolean;
    events: number;
    rateHz: number | null;
    linearSeen: boolean;
    error: string | null;
  };
}

const initial = (): SensorState => ({
  running: false,
  secure: typeof window !== 'undefined' && window.isSecureContext,
  gps: {
    supported: typeof navigator !== 'undefined' && 'geolocation' in navigator,
    fixes: 0,
    rateHz: null,
    accuracyM: null,
    speedSeen: false,
    headingSeen: false,
    last: null,
    error: null,
    errorCode: null,
  },
  motion: {
    supported: typeof window !== 'undefined' && 'DeviceMotionEvent' in window,
    events: 0,
    rateHz: null,
    linearSeen: false,
    error: null,
  },
});

export const useSensorStore = create<SensorState>(initial);

type GpsListener = (fix: RecGpsLine) => void;
type MotionListener = (tMs: number, values: MotionValues) => void;

const MOTION_UI_THROTTLE_MS = 500;

class SensorHub {
  private gpsListeners = new Set<GpsListener>();
  private motionListeners = new Set<MotionListener>();
  private watchId: number | null = null;
  private motionHandler: ((e: DeviceMotionEvent) => void) | null = null;
  private gpsTimes: number[] = [];
  private motionTimes: number[] = [];
  private motionEvents = 0;
  private linearSeen = false;
  private lastMotionUi = 0;

  onGps(fn: GpsListener): () => void {
    this.gpsListeners.add(fn);
    return () => this.gpsListeners.delete(fn);
  }

  onMotion(fn: MotionListener): () => void {
    this.motionListeners.add(fn);
    return () => this.motionListeners.delete(fn);
  }

  get running(): boolean {
    return this.watchId !== null || this.motionHandler !== null;
  }

  /** Start both sensors (idempotent). Call from a tap. */
  async start(): Promise<void> {
    if (this.running) return;
    const base = initial();
    useSensorStore.setState({ ...base, running: true });
    this.gpsTimes = [];
    this.motionTimes = [];
    this.motionEvents = 0;
    this.linearSeen = false;
    // Geolocation first: its permission prompt must come from the same gesture.
    this.startGps();
    await this.startMotion();
  }

  /**
   * Ask for location again (call from a tap): after a denial or with location switched off the
   * running watch never recovers by itself, so it is replaced.
   */
  restartGps(): void {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.setGps({ error: null, errorCode: null });
    this.startGps();
  }

  stop(): void {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    if (this.motionHandler) window.removeEventListener('devicemotion', this.motionHandler);
    this.motionHandler = null;
    useSensorStore.setState({ running: false });
  }

  private startGps(): void {
    if (!useSensorStore.getState().gps.supported) {
      this.setGps({ error: 'Geolocation is not supported' });
      return;
    }
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const fix = gpsFromPosition(pos.coords, pos.timestamp, Date.now());
        if (!fix) return;
        this.gpsTimes.push(performance.now());
        if (this.gpsTimes.length > 60) this.gpsTimes.splice(0, 30);
        const g = useSensorStore.getState().gps;
        this.setGps({
          fixes: g.fixes + 1,
          rateHz: rateHz(this.gpsTimes, 8),
          accuracyM: fix.accuracyM,
          speedSeen: g.speedSeen || fix.speedMps !== null,
          headingSeen: g.headingSeen || fix.headingDeg !== null,
          last: fix,
          error: null,
          errorCode: null,
        });
        for (const fn of [...this.gpsListeners]) {
          try {
            fn(fix);
          } catch (err) {
            console.error('[sensors] gps listener failed', err);
          }
        }
      },
      (err) =>
        this.setGps({
          errorCode: err.code,
          error:
            err.code === err.PERMISSION_DENIED
              ? 'Location permission denied: allow location for this site'
              : err.code === err.TIMEOUT
                ? 'Waiting for GPS (timeout): go outside, keep the phone near the windscreen'
                : `GPS error: ${err.message}`,
        }),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
    );
  }

  private async startMotion(): Promise<void> {
    if (!useSensorStore.getState().motion.supported) {
      this.setMotion({ error: 'Motion sensors are not supported (GPS-only detection)' });
      return;
    }
    const DME = window.DeviceMotionEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DME.requestPermission === 'function') {
      try {
        if ((await DME.requestPermission()) !== 'granted') {
          this.setMotion({ error: 'Motion permission denied (GPS-only detection)' });
          return;
        }
      } catch {
        this.setMotion({ error: 'Motion permission needs a tap (GPS-only detection)' });
        return;
      }
    }
    const handler = (e: DeviceMotionEvent) => {
      const values = motionValues(e.acceleration, e.accelerationIncludingGravity);
      if (!values) return;
      const tMs = Date.now();
      const now = performance.now();
      this.motionEvents++;
      this.motionTimes.push(now);
      if (this.motionTimes.length > 240) this.motionTimes.splice(0, 120);
      if (values[0] !== null) this.linearSeen = true;
      for (const fn of [...this.motionListeners]) {
        try {
          fn(tMs, values);
        } catch (err) {
          console.error('[sensors] motion listener failed', err);
        }
      }
      if (now - this.lastMotionUi >= MOTION_UI_THROTTLE_MS) {
        this.lastMotionUi = now;
        this.setMotion({
          events: this.motionEvents,
          rateHz: rateHz(this.motionTimes, 60),
          linearSeen: this.linearSeen,
          error: null,
        });
      }
    };
    this.motionHandler = handler;
    window.addEventListener('devicemotion', handler);
  }

  private setGps(patch: Partial<SensorState['gps']>): void {
    useSensorStore.setState((s) => ({ gps: { ...s.gps, ...patch } }));
  }

  private setMotion(patch: Partial<SensorState['motion']>): void {
    useSensorStore.setState((s) => ({ motion: { ...s.motion, ...patch } }));
  }
}

export const sensorHub = new SensorHub();
