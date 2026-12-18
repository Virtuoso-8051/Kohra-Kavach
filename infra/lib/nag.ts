/**
 * cdk-nag v3 (AwsSolutions pack, run as a CDK policy-validation plugin): any unacknowledged finding,
 * error or warning, fails synthesis. Acknowledgements use CDK's native Validations API and apply to
 * the construct and everything below it. Granular ids look like `AwsSolutions-IAM5[Resource::*]`.
 * Every acknowledgement states why the finding does not apply; reasons are shared so the same
 * decision is worded the same way everywhere.
 */
import { Validations, type Acknowledgment } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';

export const NAG_REASONS = {
  nodeRuntime:
    'Plan §11 pins Lambda to nodejs22.x (supported until 30 May 2027, beyond the project lifetime). Moving to nodejs24.x is a one-line change in KkFunction.',
  cdkProviderRuntime:
    'Runtime of a CDK-managed provider function (custom resource framework); its runtime is chosen by aws-cdk-lib, not by this app.',
  cdkProviderManagedPolicy:
    'CDK-managed custom resource provider role: AWSLambdaBasicExecutionRole only lets the provider write its own logs; it has no data access.',
  xray:
    'xray:PutTraceSegments and xray:PutTelemetryRecords do not support resource-level permissions, so active tracing needs Resource "*".',
  iotDescribeEndpoint:
    'iot:DescribeEndpoint does not support resource-level permissions; this read-only call returns the account IoT data endpoint at deploy time.',
  ddbPitr:
    'Tables hold short-lived operational state with TTL (2 min to 7 days, plan §7). Point-in-time recovery would keep deleted rows for up to 35 days, against the privacy rule that raw data expires (plan §10).',
  s3AccessLogs:
    'Hackathon-scale bucket with private access only (block public access, SSL-only). Server access logs would need another bucket and are not needed; CloudTrail covers management events.',
} as const;

export function acknowledge(scope: IConstruct, ...rules: Acknowledgment[]): void {
  Validations.of(scope).acknowledge(...rules);
}
