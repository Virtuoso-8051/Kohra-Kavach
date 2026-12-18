/**
 * GET /v1/time
 * Server clock for NTP-style sync on phones (Cristian's algorithm, best of 5 by RTT, plan §6.9).
 * Deliberately minimal: no I/O, the timestamp is taken as late as possible, never cached.
 */
import { TimeResponse } from '@kk/core/protocol';
import { NO_STORE, ok, withRequest } from '../lib/http.js';

export const handler = withRequest('time', async () => ok(TimeResponse, { serverMs: Date.now() }, NO_STORE));
