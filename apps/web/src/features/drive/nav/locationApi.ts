/**
 * Amazon Location v2 (Places + Routes) from the browser with the referrer-restricted API key that
 * already serves the map tiles. The key is never configured separately: it is read from the map
 * style URL in /config.json. Requests carry only the search text and coordinates needed to answer
 * them; nothing identifies the user.
 */
import { buildCumulative, type LonLatTuple } from '@kk/core/geo';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LocationApiConfig {
  region: string;
  key: string;
  fetch?: FetchLike;
}

/** API key from an Amazon Location style URL (`...descriptor?key=...`), else null. */
export function apiKeyFromStyleUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get('key');
  } catch {
    return null;
  }
}

export function locationApiFrom(
  cfg: { region: string; mapStyleUrl: string } | null,
): LocationApiConfig | null {
  const key = apiKeyFromStyleUrl(cfg?.mapStyleUrl);
  return cfg && key ? { region: cfg.region, key } : null;
}

export interface PlaceSuggestion {
  id: string;
  title: string;
  /** Second line (address label when it differs from the title). */
  subtitle: string;
  /** Known only for some results; otherwise resolved with getPlace / geocode. */
  position: { lat: number; lon: number } | null;
  kind: 'place' | 'query';
}

export interface ResolvedPlace {
  title: string;
  lat: number;
  lon: number;
}

export class LocationApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(
  api: LocationApiConfig,
  service: 'places' | 'routes',
  path: string,
  body: unknown | null,
  signal?: AbortSignal,
): Promise<T> {
  const f = api.fetch ?? ((i, init) => fetch(i, init));
  const sep = path.includes('?') ? '&' : '?';
  const url = `https://${service}.geo.${api.region}.amazonaws.com/v2/${path}${sep}key=${encodeURIComponent(api.key)}`;
  const res = await f(url, {
    method: body === null ? 'GET' : 'POST',
    headers: body === null ? undefined : { 'Content-Type': 'application/json' },
    body: body === null ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { message?: string; Message?: string };
      msg = j.message ?? j.Message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new LocationApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

const toLatLon = (p: unknown): { lat: number; lon: number } | null =>
  Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number'
    ? { lon: p[0], lat: p[1] }
    : null;

interface SuggestResponse {
  ResultItems?: Array<{
    Title?: string;
    SuggestResultItemType?: 'Place' | 'Query';
    Place?: { PlaceId?: string; Address?: { Label?: string }; Position?: number[] };
    Query?: { QueryId?: string };
  }>;
}

/** Suggestions for the "Where to?" box, biased to the user's position (India only). */
export async function suggestPlaces(
  api: LocationApiConfig,
  text: string,
  bias: { lat: number; lon: number } | null,
  lang: 'en' | 'hi',
  signal?: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const q = text.trim();
  if (q.length < 2) return [];
  const r = await call<SuggestResponse>(
    api,
    'places',
    'suggest',
    {
      QueryText: q.slice(0, 200),
      MaxResults: 6,
      // Bias (not filter) to where the user is; the field-test area when the position is still unknown.
      BiasPosition: bias ? [bias.lon, bias.lat] : [85.1376, 25.5941],
      Filter: { IncludeCountries: ['IND'] },
      Language: lang,
    },
    signal,
  );
  const out: PlaceSuggestion[] = [];
  for (const it of r.ResultItems ?? []) {
    const title = it.Title ?? '';
    if (!title) continue;
    if (it.SuggestResultItemType === 'Place' && it.Place?.PlaceId) {
      const label = it.Place.Address?.Label ?? '';
      const [head, ...rest] = title.split(', ');
      out.push({
        id: it.Place.PlaceId,
        title: head ?? title,
        subtitle: label && label !== head ? rest.join(', ') || label : '',
        position: toLatLon(it.Place.Position),
        kind: 'place',
      });
    } else if (it.SuggestResultItemType === 'Query') {
      out.push({ id: `q:${title}`, title, subtitle: '', position: null, kind: 'query' });
    }
  }
  return out;
}

/** Position of a suggestion (GetPlace for places, Geocode for query suggestions). */
export async function resolveSuggestion(
  api: LocationApiConfig,
  s: PlaceSuggestion,
  bias: { lat: number; lon: number } | null,
  lang: 'en' | 'hi',
  signal?: AbortSignal,
): Promise<ResolvedPlace> {
  if (s.position) return { title: s.title, ...s.position };
  if (s.kind === 'place') {
    const r = await call<{ Title?: string; Position?: number[] }>(
      api,
      'places',
      `place/${encodeURIComponent(s.id)}?language=${lang}`,
      null,
      signal,
    );
    const p = toLatLon(r.Position);
    if (!p) throw new LocationApiError('Place has no position', 404);
    return { title: s.title, ...p };
  }
  const r = await call<{ ResultItems?: Array<{ Title?: string; Position?: number[] }> }>(
    api,
    'places',
    'geocode',
    {
      QueryText: s.title.slice(0, 200),
      MaxResults: 1,
      ...(bias ? { BiasPosition: [bias.lon, bias.lat] } : {}),
      Filter: { IncludeCountries: ['IND'] },
      Language: lang,
    },
    signal,
  );
  const p = toLatLon(r.ResultItems?.[0]?.Position);
  if (!p) throw new LocationApiError('No position for this search', 404);
  return { title: s.title, ...p };
}

export type StepKind =
  'depart' | 'arrive' | 'left' | 'right' | 'straight' | 'uturn' | 'roundabout' | 'ramp' | 'other';

export interface NavStep {
  kind: StepKind;
  /** Chainage along the route (m) where the manoeuvre happens. */
  atM: number;
  distanceM: number;
  durationS: number;
  /** Instruction text from the service (English), without the trailing "Go for …". */
  instruction: string;
}

export interface NavRoute {
  coords: LonLatTuple[];
  cumM: number[];
  distanceM: number;
  durationS: number;
  steps: NavStep[];
  /** Major roads on the route, e.g. ["NH-48"]. */
  roads: string[];
}

interface RouteStep {
  Type?: string;
  Distance?: number;
  Duration?: number;
  GeometryOffset?: number;
  Instruction?: string;
  TurnStepDetails?: { SteeringDirection?: string };
  KeepStepDetails?: { SteeringDirection?: string };
  RampStepDetails?: { SteeringDirection?: string };
  ExitStepDetails?: { SteeringDirection?: string };
}
interface RoutesResponse {
  Routes?: Array<{
    Summary?: { Distance?: number; Duration?: number };
    MajorRoadLabels?: Array<{
      RouteNumber?: { Value?: string };
      RoadName?: { Value?: string };
    }>;
    Legs?: Array<{
      Geometry?: { LineString?: number[][] };
      VehicleLegDetails?: { TravelSteps?: RouteStep[] };
    }>;
  }>;
}

function stepKind(s: RouteStep): StepKind {
  const type = s.Type ?? '';
  if (type === 'Depart') return 'depart';
  if (type === 'Arrive') return 'arrive';
  if (type === 'UTurn') return 'uturn';
  if (type.startsWith('Roundabout')) return 'roundabout';
  const dir = (s.TurnStepDetails ?? s.KeepStepDetails ?? s.RampStepDetails ?? s.ExitStepDetails)
    ?.SteeringDirection;
  if (dir === 'Left') return 'left';
  if (dir === 'Right') return 'right';
  if (dir === 'Straight' || type === 'Continue' || type === 'ContinueHighway') return 'straight';
  if (type === 'Ramp' || type === 'Exit' || type === 'EnterHighway') return 'ramp';
  return 'other';
}

/** Parse a CalculateRoutes response (Simple geometry) into one drivable route. */
export function parseRoute(r: RoutesResponse): NavRoute | null {
  const route = r.Routes?.[0];
  if (!route) return null;
  const coords: LonLatTuple[] = [];
  const steps: Array<RouteStep & { offset: number }> = [];
  for (const leg of route.Legs ?? []) {
    const base = coords.length;
    for (const p of leg.Geometry?.LineString ?? []) {
      if (typeof p[0] !== 'number' || typeof p[1] !== 'number') continue;
      const prev = coords.at(-1);
      // Legs share their joining vertex; also drop exact duplicates (zero-length segments).
      if (prev && prev[0] === p[0] && prev[1] === p[1]) continue;
      coords.push([p[0], p[1]]);
    }
    for (const s of leg.VehicleLegDetails?.TravelSteps ?? [])
      steps.push({ ...s, offset: Math.min(coords.length - 1, base + (s.GeometryOffset ?? 0)) });
  }
  if (coords.length < 2) return null;
  const cumM = buildCumulative(coords);
  const total = cumM.at(-1) ?? 0;
  return {
    coords,
    cumM,
    distanceM: route.Summary?.Distance ?? total,
    durationS: route.Summary?.Duration ?? steps.reduce((a, s) => a + (s.Duration ?? 0), 0),
    steps: steps.map((s) => ({
      kind: stepKind(s),
      atM: cumM[Math.max(0, s.offset)] ?? 0,
      distanceM: s.Distance ?? 0,
      durationS: s.Duration ?? 0,
      instruction: (s.Instruction ?? '').replace(/\s*Go for .*$/i, '').trim(),
    })),
    roads: (route.MajorRoadLabels ?? [])
      .map((l) => l.RouteNumber?.Value ?? l.RoadName?.Value ?? '')
      .filter(Boolean),
  };
}

/** Fastest car route from `from` to `to` (heading helps pick the right side of a divided road). */
export async function calculateRoute(
  api: LocationApiConfig,
  from: { lat: number; lon: number; headingDeg?: number | null },
  to: { lat: number; lon: number },
  signal?: AbortSignal,
): Promise<NavRoute> {
  const r = await call<RoutesResponse>(
    api,
    'routes',
    'routes',
    {
      Origin: [from.lon, from.lat],
      Destination: [to.lon, to.lat],
      ...(from.headingDeg !== null &&
      from.headingDeg !== undefined &&
      Number.isFinite(from.headingDeg)
        ? { OriginOptions: { Heading: ((from.headingDeg % 360) + 360) % 360 } }
        : {}),
      TravelMode: 'Car',
      LegGeometryFormat: 'Simple',
      TravelStepType: 'Default',
      LegAdditionalFeatures: ['TravelStepInstructions', 'Summary'],
      InstructionsMeasurementSystem: 'Metric',
      Languages: ['en'],
    },
    signal,
  );
  const route = parseRoute(r);
  if (!route) throw new LocationApiError('No route found', 404);
  return route;
}
