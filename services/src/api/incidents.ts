/**
 * GET /v1/incidents: recent incidents (newest first), public and read-only. The Control Room loads
 * this on open and on its snapshot refresh; live changes arrive on kk/v1/ops/incidents.
 */
import { IncidentListX } from '../lib/incident-model.js';
import { requireEnv } from '../lib/env.js';
import { ok, withRequest } from '../lib/http.js';
import { recentIncidents } from '../lib/incident-store.js';

export const MAX_INCIDENTS = 50;

export const handler = withRequest('incidents', async () => {
  const incidents = await recentIncidents(requireEnv('INCIDENTS_TABLE'), MAX_INCIDENTS);
  return ok(IncidentListX, { incidents });
});
