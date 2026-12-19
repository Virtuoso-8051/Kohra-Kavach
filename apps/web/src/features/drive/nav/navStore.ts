/**
 * Navigation state for Drive ("Where to?"): the destination, the calculated route and live progress
 * along it. Follows the GPS store while a route exists, reroutes when off the route, and never
 * blocks the Kohra Kavach session: navigation and hazard alerts run side by side.
 * Nothing here is stored or uploaded; the destination lives only in memory and Drive clears it
 * (clearNavigation, from resetDriveStore) when the page is left.
 */
import { create } from 'zustand';
import { useSensorStore } from '../../../live/sensorHub';
import {
  calculateRoute,
  type LocationApiConfig,
  type NavRoute,
  type ResolvedPlace,
} from './locationApi';
import { OffRouteTracker, routeProgress, type RouteProgress } from './progress';

export type NavStatus = 'idle' | 'routing' | 'ready' | 'error';

interface NavState {
  status: NavStatus;
  destination: ResolvedPlace | null;
  route: NavRoute | null;
  progress: RouteProgress | null;
  rerouting: boolean;
  reroutes: number;
  error: string | null;
}

export const useNavStore = create<NavState>(() => ({
  status: 'idle',
  destination: null,
  route: null,
  progress: null,
  rerouting: false,
  reroutes: 0,
  error: null,
}));

let api: LocationApiConfig | null = null;
let abort: AbortController | null = null;
let offGps: (() => void) | null = null;
const tracker = new OffRouteTracker();

export function setNavApi(next: LocationApiConfig | null): void {
  api = next;
}

function currentFix(): { lat: number; lon: number; headingDeg: number | null } | null {
  const g = useSensorStore.getState().gps.last;
  return g
    ? { lat: g.lat, lon: g.lon, headingDeg: g.speedMps && g.speedMps > 2 ? g.headingDeg : null }
    : null;
}

async function route(reroute: boolean): Promise<void> {
  const dest = useNavStore.getState().destination;
  const from = currentFix();
  if (!dest) return;
  if (!api) {
    useNavStore.setState({ status: 'error', error: 'Navigation is not configured' });
    return;
  }
  if (!from) {
    useNavStore.setState({ status: 'error', error: 'no-fix' });
    return;
  }
  abort?.abort();
  const ac = new AbortController();
  abort = ac;
  useNavStore.setState(
    reroute ? { rerouting: true } : { status: 'routing', error: null, route: null, progress: null },
  );
  try {
    const r = await calculateRoute(api, from, dest, ac.signal);
    if (ac.signal.aborted) return;
    tracker.reset();
    useNavStore.setState((s) => ({
      status: 'ready',
      route: r,
      progress: routeProgress(r, from),
      rerouting: false,
      reroutes: s.reroutes + (reroute ? 1 : 0),
      error: null,
    }));
  } catch (err) {
    if (ac.signal.aborted) return;
    const msg = err instanceof Error ? err.message : String(err);
    // A failed reroute keeps the old route on screen.
    useNavStore.setState(reroute ? { rerouting: false } : { status: 'error', error: msg });
  }
}

function onFix(): void {
  const s = useNavStore.getState();
  const g = useSensorStore.getState().gps.last;
  // Destination chosen before the first fix: route as soon as the position is known.
  if (g && s.status === 'error' && s.error === 'no-fix' && s.destination) {
    void route(false);
    return;
  }
  if (!s.route || !g) return;
  const p = routeProgress(s.route, g, s.progress?.atM ?? null);
  useNavStore.setState({ progress: p });
  if (!s.rerouting && !p.arrived && tracker.update(p.offRouteM, g.accuracyM, g.tMs || Date.now()))
    void route(true);
}

function watchGps(): void {
  if (offGps) return;
  let last: unknown = null;
  offGps = useSensorStore.subscribe((st) => {
    if (st.gps.last === last) return;
    last = st.gps.last;
    onFix();
  });
}

/** Navigate to a place from the current position. */
export function navigateTo(place: ResolvedPlace): Promise<void> {
  useNavStore.setState({ destination: place, reroutes: 0 });
  watchGps();
  return route(false);
}

/** Try the route again (e.g. after the first GPS fix arrived). */
export function retryRoute(): Promise<void> {
  return route(false);
}

export function clearNavigation(): void {
  abort?.abort();
  abort = null;
  offGps?.();
  offGps = null;
  tracker.reset();
  useNavStore.setState({
    status: 'idle',
    destination: null,
    route: null,
    progress: null,
    rerouting: false,
    reroutes: 0,
    error: null,
  });
}
