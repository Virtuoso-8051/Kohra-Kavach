/**
 * Structured JSON logging with Powertools Logger. The service name comes from
 * POWERTOOLS_SERVICE_NAME (set per function by CDK); the level from POWERTOOLS_LOG_LEVEL.
 * Never log payload identity, IPs or raw request bodies (privacy, plan §10).
 */
import { Logger } from '@aws-lambda-powertools/logger';

export const logger = new Logger({
  serviceName: process.env.POWERTOOLS_SERVICE_NAME ?? 'kk-services',
  persistentKeys: { project: 'kohra-kavach' },
});
