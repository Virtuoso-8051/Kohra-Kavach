import { readFileSync } from 'node:fs';
import { loadCorridor } from '@kk/core/geo';
import { describe, expect, it } from 'vitest';
import {
  CorridorSwitcher,
  corridorAt,
  distanceToCorridorM,
  SWITCH_AFTER,
} from '../src/live/corridorAuto';
import { useDevMode, DEV_TAPS } from '../src/features/drive/devMode';
import {
  apiKeyFromStyleUrl,
  calculateRoute,
  locationApiFrom,
  parseRoute,
  resolveSuggestion,
  suggestPlaces,
  type LocationApiConfig,
} from '../src/features/drive/nav/locationApi';
import { OffRouteTracker, routeProgress } from '../src/features/drive/nav/progress';

const corridor = (id: string) =>
  loadCorridor(
    JSON.parse(
      readFileSync(new URL(`../../../data/corridors/${id}.json`, import.meta.url), 'utf8'),
    ),
  );

/** A straight route north along lon 85.1 (about 1.1 km per 0.01 deg) with a right turn half way. */
const ROUTE_RESPONSE = {
  Routes: [
    {
      Summary: { Distance: 2224, Duration: 200 },
      MajorRoadLabels: [{ RouteNumber: { Value: 'NH-48' } }],
      Legs: [
        {
          Geometry: {
            LineString: [
              [85.1, 25.5],
              [85.1, 25.51],
              [85.1, 25.51],
              [85.1, 25.52],
            ],
          },
          VehicleLegDetails: {
            TravelSteps: [
              {
                Type: 'Depart',
                Distance: 1112,
                Duration: 100,
                GeometryOffset: 0,
                Instruction: 'Head north. Go for 1.1 km.',
              },
              {
                Type: 'Turn',
                Distance: 1112,
                Duration: 100,
                GeometryOffset: 1,
                Instruction: 'Turn right onto NH-48. Go for 1.1 km.',
                TurnStepDetails: { SteeringDirection: 'Right' },
              },
              {
                Type: 'Arrive',
                Distance: 0,
                Duration: 0,
                GeometryOffset: 3,
                Instruction: 'Arrive at your destination.',
              },
            ],
          },
        },
      ],
    },
  ],
};

function fakeFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const out = handler(url, init);
    return new Response(JSON.stringify(out), { status: 200 });
  };
  return { f, calls };
}

describe('Location API (Places + Routes v2 with the map key)', () => {
  it('reads the key from the map style URL', () => {
    const url =
      'https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Standard/descriptor?key=v1.public.abc&color-scheme=Light';
    expect(apiKeyFromStyleUrl(url)).toBe('v1.public.abc');
    expect(apiKeyFromStyleUrl('not a url')).toBeNull();
    expect(locationApiFrom({ region: 'ap-south-1', mapStyleUrl: url })).toEqual({
      region: 'ap-south-1',
      key: 'v1.public.abc',
    });
    expect(locationApiFrom(null)).toBeNull();
  });

  it('suggest: biased to my position, India only, places and queries', async () => {
    const { f, calls } = fakeFetch(() => ({
      ResultItems: [
        {
          Title: 'Test Town, Test State, India',
          SuggestResultItemType: 'Place',
          Place: { PlaceId: 'p1', Address: { Label: 'Test Town, Test State, India' } },
        },
        { Title: 'test town temple', SuggestResultItemType: 'Query', Query: { QueryId: 'q' } },
      ],
    }));
    const api: LocationApiConfig = { region: 'ap-south-1', key: 'K', fetch: f };
    const r = await suggestPlaces(api, 'Test Town', { lat: 25.6, lon: 85.1 }, 'en');
    expect(calls[0]!.url).toBe('https://places.geo.ap-south-1.amazonaws.com/v2/suggest?key=K');
    expect(calls[0]!.body).toMatchObject({
      QueryText: 'Test Town',
      BiasPosition: [85.1, 25.6],
      Filter: { IncludeCountries: ['IND'] },
    });
    expect(r).toEqual([
      { id: 'p1', title: 'Test Town', subtitle: 'Test State, India', position: null, kind: 'place' },
      {
        id: 'q:test town temple',
        title: 'test town temple',
        subtitle: '',
        position: null,
        kind: 'query',
      },
    ]);
    expect(await suggestPlaces(api, 'G', null, 'en')).toEqual([]);
  });

  it('resolves a place with GetPlace and a query with Geocode', async () => {
    const { f, calls } = fakeFetch((url) =>
      url.includes('/place/')
        ? { Position: [84.99, 24.78] }
        : { ResultItems: [{ Position: [85.0, 24.7] }] },
    );
    const api: LocationApiConfig = { region: 'ap-south-1', key: 'K', fetch: f };
    const p = await resolveSuggestion(
      api,
      { id: 'p/1', title: 'Test Town', subtitle: '', position: null, kind: 'place' },
      null,
      'en',
    );
    expect(p).toEqual({ title: 'Test Town', lat: 24.78, lon: 84.99 });
    expect(calls[0]!.url).toContain('/v2/place/p%2F1?language=en&key=K');
    const q = await resolveSuggestion(
      api,
      { id: 'q:x', title: 'x', subtitle: '', position: null, kind: 'query' },
      null,
      'en',
    );
    expect(q).toEqual({ title: 'x', lat: 24.7, lon: 85.0 });
  });

  it('parses a route: geometry, chainage, steps and roads', () => {
    const r = parseRoute(ROUTE_RESPONSE)!;
    expect(r.coords).toHaveLength(3); // duplicate vertex dropped
    expect(r.distanceM).toBe(2224);
    expect(r.durationS).toBe(200);
    expect(r.roads).toEqual(['NH-48']);
    expect(r.steps.map((s) => s.kind)).toEqual(['depart', 'right', 'arrive']);
    expect(r.steps[1]!.instruction).toBe('Turn right onto NH-48.');
    expect(r.steps[1]!.atM).toBeCloseTo(1112, -1);
    expect(r.steps[2]!.atM).toBeCloseTo(2224, -1);
    expect(parseRoute({ Routes: [] })).toBeNull();
  });

  it('asks for a car route with simple geometry and instructions', async () => {
    const { f, calls } = fakeFetch(() => ROUTE_RESPONSE);
    const api: LocationApiConfig = { region: 'ap-south-1', key: 'K', fetch: f };
    await calculateRoute(api, { lat: 25.5, lon: 85.1, headingDeg: 370 }, { lat: 25.52, lon: 85.1 });
    expect(calls[0]!.url).toBe('https://routes.geo.ap-south-1.amazonaws.com/v2/routes?key=K');
    expect(calls[0]!.body).toMatchObject({
      Origin: [85.1, 25.5],
      Destination: [85.1, 25.52],
      TravelMode: 'Car',
      LegGeometryFormat: 'Simple',
      TravelStepType: 'Default',
      LegAdditionalFeatures: ['TravelStepInstructions', 'Summary'],
      OriginOptions: { Heading: 10 },
    });
  });
});

describe('route progress and rerouting', () => {
  const route = parseRoute(ROUTE_RESPONSE)!;

  it('next manoeuvre, distance and time left', () => {
    const p = routeProgress(route, { lat: 25.505, lon: 85.1 });
    expect(p.offRouteM).toBeLessThan(1);
    expect(p.atM).toBeCloseTo(556, -1);
    expect(p.next?.kind).toBe('right');
    expect(p.toNextM).toBeCloseTo(556, -1);
    expect(p.remainingM).toBeCloseTo(1668, -1);
    expect(p.remainingS).toBeCloseTo(150, 0);
    expect(p.arrived).toBe(false);
    expect(routeProgress(route, { lat: 25.5199, lon: 85.1 }).arrived).toBe(true);
  });

  it('reroutes only after more than 50 m off the route for 10 s', () => {
    const t = new OffRouteTracker();
    expect(t.update(80, 5, 0)).toBe(false);
    expect(t.update(80, 5, 9_000)).toBe(false);
    expect(t.update(80, 5, 10_000)).toBe(true);
    // Timer restarts after a reroute; coming back resets it.
    expect(t.update(80, 5, 11_000)).toBe(false);
    expect(t.update(20, 5, 15_000)).toBe(false);
    expect(t.update(80, 5, 16_000)).toBe(false);
    expect(t.update(80, 5, 25_000)).toBe(false);
    expect(t.update(80, 5, 26_000)).toBe(true);
    // A poor fix (±40 m) is not evidence of leaving the route.
    const u = new OffRouteTracker();
    expect(u.update(80, 40, 0)).toBe(false);
    expect(u.update(80, 40, 20_000)).toBe(false);
  });
});

describe('automatic road choice during a journey', () => {
  const pg = corridor('test-highway-b');
  const nh = corridor('test-highway-a');
  const all = [pg, nh];
  const onPg = { lat: 25.577627, lon: 85.127336, accuracyM: 5 };
  // Far south on Test Highway A, well away from Test Highway B.
  const sb = nh.carriageways[0]!.coords;
  const nh0 = sb[Math.floor(sb.length * 0.85)]!;
  const onNh = { lat: nh0[1], lon: nh0[0], accuracyM: 5 };

  it('finds the corridor under the fix, none far away', () => {
    expect(distanceToCorridorM(pg, onPg.lat, onPg.lon)).toBeLessThan(2);
    expect(corridorAt(all, onPg)?.corridor.id).toBe('test-highway-b');
    expect(corridorAt(all, onNh)?.corridor.id).toBe('test-highway-a');
    expect(corridorAt(all, { lat: 28.6, lon: 77.2 })).toBeNull();
  });

  it('switches only after consecutive agreeing checks, and holds when off every road', () => {
    const s = new CorridorSwitcher();
    expect(s.update(all, 'test-highway-b', onPg)).toBeNull();
    for (let i = 1; i < SWITCH_AFTER; i++) expect(s.update(all, 'test-highway-b', onNh)).toBeNull();
    expect(s.update(all, 'test-highway-b', onNh)?.id).toBe('test-highway-a');
    // Off every mapped road: keep the current corridor.
    expect(s.update(all, 'test-highway-a', { lat: 28.6, lon: 77.2 })).toBeNull();
    // A single stray fix does not switch.
    expect(s.update(all, 'test-highway-a', onPg)).toBeNull();
    expect(s.update(all, 'test-highway-a', onNh)).toBeNull();
    expect(s.update(all, 'test-highway-a', onPg)).toBeNull();
  });
});

describe('Test mode unlock', () => {
  it(`unlocks after ${DEV_TAPS} quick taps on the version label`, () => {
    useDevMode.setState({ enabled: false, taps: 0, lastTapMs: 0 });
    const results = Array.from({ length: DEV_TAPS }, () => useDevMode.getState().tap());
    expect(results.slice(0, -1).every((r) => !r)).toBe(true);
    expect(results.at(-1)).toBe(true);
    expect(useDevMode.getState().enabled).toBe(true);
    useDevMode.getState().disable();
    expect(useDevMode.getState().enabled).toBe(false);
  });
});
