/**
 * KkApi: public HTTP API (/v1) with one least-privilege Lambda per route. CORS allows only the
 * Amplify web origin and local dev servers; the stage is throttled (plan §9).
 */
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import { CorsHttpMethod, HttpApi, HttpMethod, HttpStage, LogGroupLogDestination } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import { RECORDINGS_PREFIX } from '../config.js';
import { KkFunction } from '../kk-function.js';
import { acknowledge } from '../nag.js';
import type { DataStack } from './data-stack.js';

export interface ApiStackProps extends StackProps {
  data: DataStack;
  /** Amplify branch URL (CORS origin). */
  webOrigin: string;
  devOrigins: string[];
}

/** Stage throttling (requests per second, burst). */
export const API_THROTTLE = { rateLimit: 50, burstLimit: 100 } as const;

/** Access log line: no IPs or user agents (privacy, plan §10). */
const ACCESS_LOG_FORMAT = JSON.stringify({
  requestId: '$context.requestId',
  requestTime: '$context.requestTime',
  routeKey: '$context.routeKey',
  status: '$context.status',
  responseLength: '$context.responseLength',
  responseLatencyMs: '$context.responseLatency',
  integrationLatencyMs: '$context.integrationLatency',
  integrationError: '$context.integrationErrorMessage',
  error: '$context.error.message',
});

export class ApiStack extends Stack {
  readonly apiBaseUrl: string;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const { tables, recordings } = props.data;

    const time = new KkFunction(this, 'Time', {
      entry: 'services/src/api/time.ts',
      serviceName: 'kk-api-time',
      description: 'GET /v1/time: server clock for phone clock sync',
    });

    const state = new KkFunction(this, 'State', {
      entry: 'services/src/api/state.ts',
      serviceName: 'kk-api-state',
      description: 'GET /v1/state: current hazards, flow and fog snapshot',
      environment: {
        HAZARDS_TABLE: tables.hazards.tableName,
        FLOW_TABLE: tables.flow.tableName,
        FOG_TABLE: tables.fog.tableName,
      },
    });
    state.addToRolePolicy(
      new PolicyStatement({
        sid: 'QueryStateTables',
        actions: ['dynamodb:Query'],
        resources: [tables.hazards.tableArn, tables.flow.tableArn, tables.fog.tableArn],
      }),
    );

    const corridors = new KkFunction(this, 'Corridors', {
      entry: 'services/src/api/corridors.ts',
      serviceName: 'kk-api-corridors',
      description: 'GET /v1/corridors: covered corridors and carriageways',
    });

    const recordingChunks = new KkFunction(this, 'RecordingChunks', {
      entry: 'services/src/api/recordings.ts',
      serviceName: 'kk-api-recordings',
      description: 'POST /v1/recordings/{recordingId}/chunks: presigned S3 POST for flight-recorder chunks',
      environment: { RECORDINGS_BUCKET: recordings.bucketName, RECORDINGS_PREFIX },
    });
    recordingChunks.addToRolePolicy(
      new PolicyStatement({
        sid: 'PutRecordingChunks',
        actions: ['s3:PutObject'],
        resources: [recordings.arnForObjects(`${RECORDINGS_PREFIX}*`)],
      }),
    );
    // The finding id embeds a CDK-generated cross-stack output name, so the rule is acknowledged on
    // this role as a whole; test/stacks.test.ts pins the role's exact statements instead.
    acknowledge(recordingChunks.role, {
      id: 'AwsSolutions-IAM5',
      reason:
        'Two wildcard resources, both required: X-Ray (no resource-level permissions) and s3:PutObject on <recordings bucket>/recordings/* because presigned POSTs are signed with this role and keys are per recording and chunk. Each presigned policy is still locked to one exact key, content type, size range and 5 minutes.',
    });

    const api = new HttpApi(this, 'HttpApi', {
      apiName: 'kohra-kavach',
      description: 'Kohra Kavach public HTTP API (/v1)',
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [props.webOrigin, ...props.devOrigins],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST],
        allowHeaders: ['content-type', 'authorization'],
        maxAge: Duration.hours(1),
      },
    });

    const accessLogs = new LogGroup(this, 'AccessLogs', {
      retention: RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    new HttpStage(this, 'DefaultStage', {
      httpApi: api,
      stageName: '$default',
      autoDeploy: true,
      throttle: { ...API_THROTTLE },
      accessLogSettings: {
        destination: new LogGroupLogDestination(accessLogs),
        format: AccessLogFormat.custom(ACCESS_LOG_FORMAT),
      },
    });

    const routes: Array<[string, HttpMethod, KkFunction]> = [
      ['/v1/time', HttpMethod.GET, time],
      ['/v1/state', HttpMethod.GET, state],
      ['/v1/corridors', HttpMethod.GET, corridors],
      ['/v1/recordings/{recordingId}/chunks', HttpMethod.POST, recordingChunks],
    ];
    for (const [path, method, fn] of routes) {
      api.addRoutes({ path, methods: [method], integration: new HttpLambdaIntegration(`${fn.node.id}Integration`, fn.fn) });
    }
    acknowledge(api, {
      id: 'AwsSolutions-APIG4',
      reason:
        'Anonymous by design (drivers have no accounts, plan §10): read-only clock/corridors/state and short-lived presigned uploads. Abuse is bounded by stage throttling, strict input validation and signed S3 policies. Operator routes will get a JWT authorizer (plan §9).',
    });

    this.apiBaseUrl = api.apiEndpoint;
    new CfnOutput(this, 'ApiBaseUrl', { value: api.apiEndpoint, description: 'Routes are under /v1, e.g. {ApiBaseUrl}/v1/time' });
    new CfnOutput(this, 'ApiId', { value: api.apiId });
  }
}
