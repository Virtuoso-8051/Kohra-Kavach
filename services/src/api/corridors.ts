/**
 * GET /v1/corridors
 * The corridors and carriageways the system covers (static catalogue for M0; see lib/corridors.ts).
 */
import { CORRIDORS, CorridorList } from '../lib/corridors.js';
import { ok, withRequest } from '../lib/http.js';

/** Changes only with a deploy; short public caching keeps it cheap and still fresh. */
const CACHE = 'public, max-age=300';

export const handler = withRequest('corridors', async () => ok(CorridorList, { corridors: CORRIDORS }, CACHE));
