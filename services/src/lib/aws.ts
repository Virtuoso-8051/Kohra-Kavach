/**
 * Shared AWS SDK clients, created once per Lambda execution environment and reused across
 * invocations. The region comes from the Lambda runtime (AWS_REGION).
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { tracer } from './trace.js';

/** DynamoDB document client (plain JS objects in and out), traced in X-Ray. */
export const ddb = DynamoDBDocumentClient.from(tracer.captureAWSv3Client(new DynamoDBClient({})), {
  marshallOptions: { removeUndefinedValues: true },
});
