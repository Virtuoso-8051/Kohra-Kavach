/**
 * KkApi: public HTTP API (/v1) with one least-privilege Lambda per route. CORS allows only the
 * Amplify web origin and local dev servers; the stage is throttled (plan §9). Operator routes use a
 * Cognito User Pool JWT authorizer (KkIncidents).
 */
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { AccessLogFormat } from 'aws-cdk-lib/aws-apigateway';
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod, HttpStage, LogGroupLogDestination } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import { RECORDINGS_PREFIX } from '../config.js';
import { KkFunction } from '../kk-function.js';
import { acknowledge } from '../nag.js';
import type { DataStack } from './data-stack.js';
import type { IncidentsStack } from './incidents-stack.js';
import type { WorkflowsStack } from './workflows-stack.js';

export interface ApiStackProps extends StackProps {
  data: DataStack;
  workflows: WorkflowsStack;
  incidents: IncidentsStack;
  /** Amplify branch URL (CORS origin). */
  webOrigin: string;
  devOrigins: string[];
}

/** Stage throttling (requests per second, burst). */
export const API_THROTTLE = { rateLimit: 50, burstLimit: 100 } as const;

/** Header of the optional demo key on the compute routes (services/src/lib/workflows.ts). */
export const DEMO_KEY_HEADER = 'x-kk-demo-key';

/**
 * Routes that start paid compute: 2 requests per minute, burst 2 (plus one active run per kind).
 * RouteSettings is raw JSON in CloudFormation, so the keys are written in PascalCase here.
 */
export const COMPUTE_ROUTE_THROTTLE = { ThrottlingRateLimit: 2 / 60, ThrottlingBurstLimit: 2 } as const;
export const COMPUTE_ROUTES = ['POST /v1/montecarlo', 'POST /v1/scenarios'] as const;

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
        allowHeaders: ['content-type', 'authorization', DEMO_KEY_HEADER],
        maxAge: Duration.hours(1),
      },
    });

    const accessLogs = new LogGroup(this, 'AccessLogs', {
      retention: RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const stage = new HttpStage(this, 'DefaultStage', {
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
    const wf = props.workflows;
    routes.push(
      ['/v1/montecarlo', HttpMethod.POST, wf.startMonteCarlo],
      ['/v1/scenarios', HttpMethod.POST, wf.startScenario],
      ['/v1/runs/{runId}', HttpMethod.GET, wf.runStatus],
      ['/v1/runs/{runId}/result', HttpMethod.GET, wf.runResult],
      ['/v1/runs/{runId}/stop', HttpMethod.POST, wf.stopRun],
    );
    const inc = props.incidents;
    routes.push(['/v1/incidents', HttpMethod.GET, inc.listIncidents]);
    // Operator routes: Cognito JWT (ID token, audience = the web client); the handler also requires the "operators" group.
    const operatorAuth = new HttpUserPoolAuthorizer('OperatorAuthorizer', inc.userPool, {
      userPoolClients: [inc.userPoolClient],
      authorizerName: 'operators',
    });
    const operatorRoutes: Array<[string, HttpMethod, KkFunction]> = [['/v1/incidents/{id}/ack', HttpMethod.POST, inc.ackIncident]];
    for (const [path, method, fn, authorizer] of [
      ...routes.map((r) => [...r, undefined] as const),
      ...operatorRoutes.map((r) => [...r, operatorAuth] as const),
    ]) {
      const added = api.addRoutes({
        path,
        methods: [method],
        integration: new HttpLambdaIntegration(`${fn.node.id}Integration`, fn.fn),
        ...(authorizer ? { authorizer } : {}),
      });
      // Route settings name routes by key, so the stage must be updated after the routes exist.
      for (const r of added) stage.node.addDependency(r);
    }
    (stage.node.defaultChild as CfnStage).routeSettings = Object.fromEntries(COMPUTE_ROUTES.map((key) => [key, { ...COMPUTE_ROUTE_THROTTLE }]));
    acknowledge(api, {
      id: 'AwsSolutions-APIG4',
      reason:
        'Anonymous by design (drivers have no accounts, plan §10): read-only clock/corridors/state/run status, short-lived presigned uploads, and the two compute routes (Monte Carlo, Ghost Fleet) plus the Ghost Fleet stop route (it can only end a run early), which are throttled to 2 requests/minute per route, allow one active run per kind, and can require a demo key header, plus the read-only incident list. Abuse is bounded by throttling, strict input validation and signed S3 policies. The operator route (POST /v1/incidents/{id}/ack) has a Cognito JWT authorizer (plan §9).',
    });

    this.apiBaseUrl = api.apiEndpoint;
    new CfnOutput(this, 'ApiBaseUrl', { value: api.apiEndpoint, description: 'Routes are under /v1, e.g. {ApiBaseUrl}/v1/time' });
    new CfnOutput(this, 'ApiId', { value: api.apiId });
  }
}
