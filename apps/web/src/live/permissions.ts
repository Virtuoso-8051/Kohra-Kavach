/**
 * Location permission for the one-tap start. The browser prompt must come from the Start tap
 * (sensorHub.start / restartGps call watchPosition synchronously inside it); this module then waits
 * for the first fix and classifies what went wrong, so the Drive page can show the right steps.
 */
import type { RecGpsLine } from './samples';
import { useSensorStore } from './sensorHub';

export type LocationProblem = 'denied' | 'off' | 'insecure' | 'unsupported';

export type FixWait =
  | { kind: 'fix'; fix: RecGpsLine }
  | { kind: 'problem'; problem: LocationProblem }
  | { kind: 'timeout' };

/** Permission state where the Permissions API exists ('unknown' elsewhere, e.g. older Safari). */
export async function queryLocationPermission(): Promise<PermissionState | 'unknown'> {
  try {
    if (!navigator.permissions?.query) return 'unknown';
    const s = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
    return s.state;
  } catch {
    return 'unknown';
  }
}

/** Calls `fn` when the location permission becomes 'granted' (where supported). */
export function onLocationGranted(fn: () => void): () => void {
  let status: PermissionStatus | null = null;
  let off = false;
  const on = () => {
    if (status?.state === 'granted') fn();
  };
  void navigator.permissions
    ?.query({ name: 'geolocation' as PermissionName })
    .then((s) => {
      if (off) return;
      status = s;
      s.addEventListener('change', on);
    })
    .catch(() => undefined);
  return () => {
    off = true;
    status?.removeEventListener('change', on);
  };
}

/**
 * Resolve with the first GPS fix, a permission problem, or a timeout. A denial resolves at once;
 * "position unavailable" (location switched off on the phone) can be transient, so it only counts
 * as a problem if no fix arrived before the timeout.
 */
export function waitForFirstFix(timeoutMs: number): Promise<FixWait> {
  const s0 = useSensorStore.getState();
  if (!s0.secure) return Promise.resolve({ kind: 'problem', problem: 'insecure' });
  if (!s0.gps.supported) return Promise.resolve({ kind: 'problem', problem: 'unsupported' });
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: FixWait) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsub();
      resolve(r);
    };
    const check = () => {
      const g = useSensorStore.getState().gps;
      if (g.last) finish({ kind: 'fix', fix: g.last });
      else if (g.errorCode === 1) finish({ kind: 'problem', problem: 'denied' });
    };
    const unsub = useSensorStore.subscribe(check);
    const timer = setTimeout(() => {
      const g = useSensorStore.getState().gps;
      finish(g.errorCode === 2 ? { kind: 'problem', problem: 'off' } : { kind: 'timeout' });
    }, timeoutMs);
    check();
    void queryLocationPermission().then((p) => {
      if (p === 'denied') finish({ kind: 'problem', problem: 'denied' });
    });
  });
}
