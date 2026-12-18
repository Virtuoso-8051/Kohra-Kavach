import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import type { HazardState } from '@kk/core/protocol';

/** 2026-12-18T00:00:00Z */
export const NOW = 1_797_552_000_000;
export const NOW_S = NOW / 1000;

export const context = {
  awsRequestId: 'req-test-0001',
  functionName: 'kk-test',
  functionVersion: '$LATEST',
  invokedFunctionArn: 'arn:aws:lambda:ap-south-1:123456789012:function:kk-test',
  memoryLimitInMB: '256',
  logGroupName: '/aws/lambda/kk-test',
  logStreamName: '2026/12/18/[$LATEST]test',
  callbackWaitsForEmptyEventLoop: true,
  getRemainingTimeInMillis: () => 5000,
  done: () => undefined,
  fail: () => undefined,
  succeed: () => undefined,
} as Context;

export function httpEvent(over: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 {
  return {
    version: '2.0',
    routeKey: 'GET /v1/test',
    rawPath: '/v1/test',
    rawQueryString: '',
    headers: {},
    isBase64Encoded: false,
    requestContext: {} as APIGatewayProxyEventV2['requestContext'],
    ...over,
  } as APIGatewayProxyEventV2;
}

export function hazardState(over: Partial<HazardState> = {}): HazardState {
  return {
    hazardId: 'hz-0001',
    corridor: 'yamuna-exp',
    cw: 'nb',
    band: 42,
    status: 'CONFIRMED',
    headChainageM: 84_400,
    tailChainageM: 84_260,
    tailSpeedMps: -3,
    confidence: 0.92,
    vehicles: 4,
    kinds: ['STOPPED', 'HARD_BRAKE'],
    lat: 27.6,
    lon: 77.6,
    firstSeenMs: NOW - 60_000,
    updatedMs: NOW - 1_000,
    expiresMs: NOW + 600_000,
    lastReportTDetectMs: NOW - 1_500,
    lastEventId: '3f1c2b9e-8d4a-4c1e-9b7a-2e5d6f7a8b9c',
    demo: false,
    ...over,
  };
}

export function hazardItem(state: HazardState, expiresAt = NOW_S + 3600): Record<string, unknown> {
  // logOdds/version stand in for fusion-internal attributes the API must ignore.
  return { pk: `${state.corridor}#${state.cw}`, sk: state.hazardId, state, expiresAt, logOdds: 2.1, version: 3 };
}

export function flowItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = {
    corridor: 'yamuna-exp',
    cw: 'nb',
    band: 42,
    meanSpeedMps: 5.2,
    n: 12,
    condition: 'JAM',
    windowS: 30,
    tMs: NOW - 2_000,
    shockwaveSpeedMps: -4.5,
    expiresAt: NOW_S + 3600,
    ...over,
  };
  return { pk: `${String(base.corridor)}#${String(base.cw)}`, sk: base.band, ...base };
}

export function fogBandItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = {
    corridor: 'yamuna-exp',
    cw: 'nb',
    band: 42,
    visibilityM: 40,
    uncertaintyM: 30,
    category: 'VERY_DENSE',
    confidence: 0.7,
    sources: ['METAR', 'CROWD'],
    tMs: NOW - 60_000,
    expiresAt: NOW_S + 3600,
    ...over,
  };
  return {
    pk: base.corridor,
    sk: `${String(base.cw)}#${String(base.band).padStart(4, '0')}`,
    ...base,
  };
}

export function fogStationsItem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pk: 'yamuna-exp',
    sk: '#stations',
    corridor: 'yamuna-exp',
    stations: [
      { icao: 'VIAG', lat: 27.155, lon: 77.961, visibilityM: 700, tempC: 13, dewpointC: 13, windMps: 0, obsMs: NOW - 1_800_000 },
    ],
    tMs: NOW - 30_000,
    expiresAt: NOW_S + 3600,
    ...over,
  };
}

export function parseBody(res: { body: string }): unknown {
  return JSON.parse(res.body) as unknown;
}
