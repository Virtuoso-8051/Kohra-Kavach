/** Shared S3 client (traced), created once per execution environment. */
import { S3Client } from '@aws-sdk/client-s3';
import { tracer } from './trace.js';

let client: S3Client | undefined;
export function s3(): S3Client {
  client ??= tracer.captureAWSv3Client(new S3Client({}));
  return client;
}
