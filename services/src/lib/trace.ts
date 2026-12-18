/**
 * X-Ray tracing with Powertools Tracer. Lambda active tracing records the invocation; wrapping
 * AWS SDK clients with `tracer.captureAWSv3Client` adds DynamoDB / Step Functions subsegments.
 * Outside Lambda (tests, local runs) the tracer is a no-op.
 */
import { Tracer } from '@aws-lambda-powertools/tracer';

export const tracer = new Tracer({ serviceName: process.env.POWERTOOLS_SERVICE_NAME ?? 'kk-services' });
