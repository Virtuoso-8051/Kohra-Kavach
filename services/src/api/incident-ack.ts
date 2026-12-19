/**
 * POST /v1/incidents/{id}/ack: an operator acknowledges an incident. The route has a Cognito JWT
 * authorizer (KkApi); this handler additionally requires the "operators" group.
 *
 *   OPEN      -> ACKED, and the waiting IncidentWorkflow is resumed (SendTaskSuccess)
 *   ESCALATED -> ACKED (the workflow is already monitoring; nothing to resume)
 *   ACKED     -> 200, unchanged (idempotent)
 *   CLOSED    -> 409
 * The same call acknowledges a pending suspected accident (accident stage SUSPECTED/NOTIFIED ->
 * ACKED) and resumes the accident chain, which then emails the dispatch request at once.
 * Every change is published on kk/v1/ops/incidents so every Control Room updates live.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, Context } from 'aws-lambda';
import { AckRequest } from '@kk/core/protocol';
import { z } from 'zod';
import { requireEnv } from '../lib/env.js';
import { apiError, issuesText, ok, readJsonBody, withRequest, type HttpHandler } from '../lib/http.js';
import { IncidentEventX, OPERATORS_GROUP, type IncidentItem, ackByFromClaims, groupsFromClaims, toIncidentEventX as toIncidentEvent } from '../lib/incident-model.js';
import { ackAccident, getIncident, publishIncident, resumeWorkflow, transition } from '../lib/incident-store.js';
import { logger } from '../lib/log.js';

const IncidentId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/);
const MAX_BODY_BYTES = 2048;

export const handler = withRequest('incident-ack', (async (event: APIGatewayProxyEventV2WithJWTAuthorizer, context: Context) => {
  const requestId = context.awsRequestId;
  const claims = (event.requestContext?.authorizer?.jwt?.claims ?? {}) as Record<string, unknown>;
  if (!claims.sub) return apiError(401, 'unauthorized', 'Sign in as an operator first.', requestId);
  if (!groupsFromClaims(claims).includes(OPERATORS_GROUP)) {
    return apiError(403, 'forbidden', `Only members of the "${OPERATORS_GROUP}" group can acknowledge incidents.`, requestId);
  }

  const id = IncidentId.safeParse(event.pathParameters?.id);
  if (!id.success) return apiError(400, 'invalid_incident_id', 'The incident id must be 6-64 characters: letters, digits, _ or -.', requestId);
  const body = readJsonBody(event, MAX_BODY_BYTES, true);
  if (!body.ok) return apiError(body.status, body.error, body.message, requestId);
  const req = AckRequest.safeParse(body.value ?? {});
  if (!req.success) return apiError(400, 'invalid_body', issuesText(req.error.issues), requestId);

  const table = requireEnv('INCIDENTS_TABLE');
  const nowMs = Date.now();
  const ackBy = ackByFromClaims(claims);
  const r = await transition(table, id.data, {
    from: ['OPEN', 'ESCALATED'],
    set: { status: 'ACKED', ackBy, ackMs: nowMs, updatedMs: nowMs, ...(req.data.note ? { ackNote: req.data.note } : {}) },
    remove: ['taskToken'],
  });
  if (r.ok && r.old?.status === 'OPEN' && r.old.taskToken) {
    const resumed = await resumeWorkflow(r.old.taskToken, { ackBy, ackMs: nowMs });
    logger.info('workflow resumed by acknowledgement', { incidentId: id.data, resumed });
  }
  // A pending suspected accident is acknowledged by the same click (status may already be ACKED).
  const accidentRow = await ackAccident(table, id.data, ackBy, nowMs);
  const accidentOld = accidentRow?.accident ? accidentRow : null;
  if (accidentOld?.accidentToken) {
    const resumed = await resumeWorkflow(accidentOld.accidentToken, { ackBy, ackMs: nowMs });
    logger.info('accident chain resumed by acknowledgement', { incidentId: id.data, resumed });
  }

  let updated: IncidentItem | undefined;
  if (accidentOld?.accident) {
    // Read after the status transition, so it already carries ACKED when that succeeded.
    const { accidentToken: _used, ...rest } = accidentOld;
    updated = { ...rest, updatedMs: nowMs, accident: { ...accidentOld.accident, stage: 'ACKED', ackedMs: nowMs, ackBy } };
  } else if (r.ok && r.item) {
    updated = r.item;
  }
  if (!updated) {
    const current = await getIncident(table, id.data);
    if (!current) return apiError(404, 'incident_not_found', `No incident ${id.data}.`, requestId);
    if (current.status === 'ACKED') return ok(IncidentEventX, toIncidentEvent(current));
    return apiError(409, 'incident_closed', `Incident ${id.data} is ${current.status} and can no longer be acknowledged.`, requestId);
  }
  const inc = toIncidentEvent(updated);
  await publishIncident(inc);
  logger.info('incident acknowledged', { incidentId: id.data, from: r.old?.status ?? updated.status, accident: accidentOld ? 'ACKED' : null });
  return ok(IncidentEventX, inc);
}) as unknown as HttpHandler);
