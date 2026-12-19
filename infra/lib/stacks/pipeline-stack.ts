/**
 * KkPipeline: the real-time pipeline (fusion, stream, data lake, alerts and recording ingest).
 *
 *   kk/v1/rep/#  --IoT Rule--> Fusion Lambda --> Hazards (#fusion item) --> retained kk/v1/haz/*
 *                                            \-> EventBridge bus kavach-events (IncidentOpened)
 *   kk/v1/tel/#, rep/#      --IoT Rule--> Kinesis (1 provisioned shard, partition corridor#cw)
 *   kk/v1/haz/#, lat/#, ops/# --IoT Rule--> same stream (archive)
 *   Kinesis --> Flow Lambda (telemetry only, event filter) --> retained kk/v1/flow/*, Flow table,
 *                                                             passing evidence into fusion
 *   Kinesis --> Firehose --> S3 lake raw/dt=YYYY-MM-DD/hr=HH/ (GZIP JSON lines, 60 s, 14 days)
 *   kk/v1/lat/# --IoT Rule--> CloudWatch metrics KohraKavach/AlertLatencyMs{Fast,Confirm}
 *   Scheduler: every minute {"kind":"tick"} -> Fusion; every 10 min -> Fog ingest -> retained kk/v1/fog/*
 *
 * Every rule sends failures to its own log group. Removed completely with the stack.
 */
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { EventBus } from 'aws-cdk-lib/aws-events';
import { Effect, PolicyDocument, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { CfnTopicRule } from 'aws-cdk-lib/aws-iot';
import { Stream, StreamEncryption, StreamMode } from 'aws-cdk-lib/aws-kinesis';
import { CfnDeliveryStream } from 'aws-cdk-lib/aws-kinesisfirehose';
import { FilterCriteria, FilterRule, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { KinesisEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { LogGroup, LogStream, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3';
import { Schedule, ScheduleExpression, ScheduleTargetInput } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import { TOPIC_ROOT, topicFilters } from '@kk/core/protocol';
import type { Construct } from 'constructs';
import { KkFunction } from '../kk-function.js';
import { NAG_REASONS, acknowledge } from '../nag.js';
import { IOT_SQL_VERSION, LATENCY_NAMESPACE, archiveSql, fusionSql, latencyMetricName, latencySql } from '../pipeline-rules.js';
import type { DataStack } from './data-stack.js';
import type { RealtimeStack } from './realtime-stack.js';

export interface PipelineStackProps extends StackProps {
  data: DataStack;
  realtime: RealtimeStack;
  /** Role id of the Ghost Fleet Lambda: fusion trusts src 'ghost' only from this principal. */
  ghostFleetRoleId: string;
}

/** Provisioned shards. Never on-demand Advantage: it carries an account-level minimum charge that provisioned shards avoid. */
export const STREAM_SHARDS = 1;
export const LAKE_RETENTION_DAYS = 14;
export const LAKE_PREFIX = 'raw/';
export const EVENT_BUS_NAME = 'kavach-events';

const TOPIC_WILDCARDS_REASON =
  'Topic wildcards cover only the dynamic {corridor}/{cw}/{band} segments under one fixed kk/v1/<kind>/ prefix; per-band retained topics cannot be listed statically (plan §5.1).';

export class PipelineStack extends Stack {
  readonly stream: Stream;
  readonly lake: Bucket;
  readonly bus: EventBus;
  readonly fusion: KkFunction;
  readonly flow: KkFunction;
  readonly fog: KkFunction;

  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, props);
    const { tables } = props.data;
    const iotEndpoint = props.realtime.iotEndpoint;
    const iotTopicArn = (name: string) => `arn:${this.partition}:iot:${this.region}:${this.account}:topic/${name}`;
    const retainedPublish = (sid: string, kinds: string[]) =>
      new PolicyStatement({
        sid,
        actions: ['iot:Publish', 'iot:RetainPublish'],
        resources: kinds.map((k) => iotTopicArn(`${TOPIC_ROOT}/${k}/*`)),
      });

    // ---------------------------------------------------------------- storage and buses
    this.lake = new Bucket(this, 'Lake', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: BucketEncryption.S3_MANAGED,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      autoDeleteObjects: true,
      removalPolicy: RemovalPolicy.DESTROY,
      lifecycleRules: [
        { id: `expire-after-${LAKE_RETENTION_DAYS}-days`, expiration: Duration.days(LAKE_RETENTION_DAYS), abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
    });
    acknowledge(this.lake, { id: 'AwsSolutions-S1', reason: NAG_REASONS.s3AccessLogs });

    this.stream = new Stream(this, 'Stream', {
      streamMode: StreamMode.PROVISIONED,
      shardCount: STREAM_SHARDS,
      retentionPeriod: Duration.hours(24),
      encryption: StreamEncryption.MANAGED,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.bus = new EventBus(this, 'Bus', { eventBusName: EVENT_BUS_NAME });

    // ---------------------------------------------------------------- Lambdas
    this.fusion = new KkFunction(this, 'Fusion', {
      entry: 'services/src/fusion/handler.ts',
      serviceName: 'kk-fusion',
      description: 'Confirm path: fuse hazard reports, publish retained hazard bands, emit IncidentOpened; minute tick',
      memorySize: 512,
      timeout: Duration.seconds(15),
      environment: {
        HAZARDS_TABLE: tables.hazards.tableName,
        REPORTS_TABLE: tables.reports.tableName,
        RATE_LIMIT_TABLE: tables.rateLimit.tableName,
        EVENT_BUS_NAME: this.bus.eventBusName,
        IOT_ENDPOINT: iotEndpoint,
        GHOST_FLEET_ROLE_ID: props.ghostFleetRoleId,
      },
    });
    this.fusion.addToRolePolicy(new PolicyStatement({ sid: 'FusionState', actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query'], resources: [tables.hazards.tableArn] }));
    this.fusion.addToRolePolicy(new PolicyStatement({ sid: 'ReportAudit', actions: ['dynamodb:PutItem'], resources: [tables.reports.tableArn] }));
    this.fusion.addToRolePolicy(new PolicyStatement({ sid: 'RateLimit', actions: ['dynamodb:UpdateItem'], resources: [tables.rateLimit.tableArn] }));
    this.fusion.addToRolePolicy(retainedPublish('PublishHazardBands', ['haz']));
    this.fusion.addToRolePolicy(new PolicyStatement({ sid: 'IncidentEvents', actions: ['events:PutEvents'], resources: [this.bus.eventBusArn] }));

    this.flow = new KkFunction(this, 'Flow', {
      entry: 'services/src/flow/handler.ts',
      serviceName: 'kk-flow',
      description: 'Flow path: corridor traffic state from telemetry, passing evidence into fusion',
      memorySize: 512,
      timeout: Duration.seconds(30),
      environment: {
        HAZARDS_TABLE: tables.hazards.tableName,
        FLOW_TABLE: tables.flow.tableName,
        EVENT_BUS_NAME: this.bus.eventBusName,
        IOT_ENDPOINT: iotEndpoint,
      },
    });
    this.flow.addToRolePolicy(new PolicyStatement({ sid: 'FusionState', actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [tables.hazards.tableArn] }));
    this.flow.addToRolePolicy(new PolicyStatement({ sid: 'FlowRows', actions: ['dynamodb:BatchWriteItem'], resources: [tables.flow.tableArn] }));
    this.flow.addToRolePolicy(retainedPublish('PublishFlowAndHazardBands', ['flow', 'haz']));
    this.flow.addToRolePolicy(new PolicyStatement({ sid: 'IncidentEvents', actions: ['events:PutEvents'], resources: [this.bus.eventBusArn] }));
    this.flow.fn.addEventSource(
      new KinesisEventSource(this.stream, {
        // LATEST: a brand-new mapping starts polling only some time after CREATE_COMPLETE and skips what was
        // published meanwhile (the first rehearsal, run ~1 min after the first deploy, saw no flow). Wait a few
        // minutes after (re)creating the stack before rehearsing. Switching to TRIM_HORIZON would replace the
        // mapping, which fails in place (one mapping per stream/function: 409 AlreadyExists) and needs a
        // two-step deploy (remove the source, deploy, add it back).
        startingPosition: StartingPosition.LATEST,
        batchSize: 500,
        maxBatchingWindow: Duration.seconds(1),
        retryAttempts: 2,
        bisectBatchOnError: true,
        maxRecordAge: Duration.minutes(5),
        parallelizationFactor: 1,
        filters: [FilterCriteria.filter({ data: { kkTopic: FilterRule.beginsWith(`${TOPIC_ROOT}/tel/`) } })],
      }),
    );

    this.fog = new KkFunction(this, 'Fog', {
      entry: 'services/src/fog/handler.ts',
      serviceName: 'kk-fog',
      description: 'Fog ingest: METAR + Open-Meteo -> per-band visibility, retained fog state',
      timeout: Duration.seconds(60),
      environment: { FOG_TABLE: tables.fog.tableName, IOT_ENDPOINT: iotEndpoint },
    });
    this.fog.addToRolePolicy(new PolicyStatement({ sid: 'FogRows', actions: ['dynamodb:GetItem', 'dynamodb:BatchWriteItem'], resources: [tables.fog.tableArn] }));
    this.fog.addToRolePolicy(retainedPublish('PublishFog', ['fog']));

    for (const f of [this.fusion, this.flow, this.fog]) {
      acknowledge(f.role, { id: 'AwsSolutions-IAM5', reason: `${NAG_REASONS.xray} ${TOPIC_WILDCARDS_REASON}` });
    }

    // ---------------------------------------------------------------- schedules
    const schedulerRole = new Role(this, 'SchedulerRole', {
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
      description: 'EventBridge Scheduler: invoke the fusion tick and the fog ingest only',
    });
    acknowledge(schedulerRole, {
      id: 'AwsSolutions-IAM5',
      reason: 'Added by the CDK LambdaInvoke target: lambda:InvokeFunction on the two scheduled functions and their versions (<arn>:*); nothing else.',
    });
    new Schedule(this, 'TickEveryMinute', {
      description: 'Fusion decay/expiry tick and retained band refresh (also keeps one fusion environment warm)',
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      target: new LambdaInvoke(this.fusion.fn, { role: schedulerRole, input: ScheduleTargetInput.fromObject({ kind: 'tick' }), retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
    });
    new Schedule(this, 'FogEveryTenMinutes', {
      description: 'Fog ingest (METAR + Open-Meteo)',
      schedule: ScheduleExpression.rate(Duration.minutes(10)),
      target: new LambdaInvoke(this.fog.fn, { role: schedulerRole, input: ScheduleTargetInput.fromObject({ kind: 'fog' }), retryAttempts: 1, maxEventAge: Duration.minutes(5) }),
    });

    // ---------------------------------------------------------------- IoT rules
    const ruleErrors = new LogGroup(this, 'RuleErrors', { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
    const rulesRole = new Role(this, 'IotRulesRole', {
      assumedBy: new ServicePrincipal('iot.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
      description: 'IoT Rules: write the pipeline stream, latency metrics and rule error logs only',
      inlinePolicies: {
        Rules: new PolicyDocument({
          statements: [
            new PolicyStatement({ sid: 'PutStream', actions: ['kinesis:PutRecord'], resources: [this.stream.streamArn] }),
            new PolicyStatement({
              sid: 'LatencyMetrics',
              actions: ['cloudwatch:PutMetricData'],
              resources: ['*'],
              conditions: { StringEquals: { 'cloudwatch:namespace': LATENCY_NAMESPACE } },
            }),
            new PolicyStatement({
              sid: 'RuleErrorLogs',
              actions: ['logs:CreateLogStream', 'logs:DescribeLogStreams', 'logs:PutLogEvents'],
              resources: [ruleErrors.logGroupArn, `${ruleErrors.logGroupArn}:log-stream:*`],
            }),
          ],
        }),
      },
    });
    acknowledge(rulesRole, {
      id: 'AwsSolutions-IAM5',
      reason:
        'cloudwatch:PutMetricData has no resource-level permissions (restricted to the KohraKavach namespace by condition); log-stream:* is the rule error log group\'s own streams, created by IoT.',
    });
    const errorAction = { cloudwatchLogs: { logGroupName: ruleErrors.logGroupName, roleArn: rulesRole.roleArn } };
    const rule = (id: string, description: string, sql: string, actions: CfnTopicRule.ActionProperty[]) =>
      new CfnTopicRule(this, id, {
        topicRulePayload: { description, sql, awsIotSqlVersion: IOT_SQL_VERSION, ruleDisabled: false, actions, errorAction },
      });
    const toStream = (partitionKey: string): CfnTopicRule.ActionProperty => ({
      kinesis: { streamName: this.stream.streamName, partitionKey, roleArn: rulesRole.roleArn },
    });

    const fusionRule = rule('FusionReportsRule', 'Hazard reports to the fusion Lambda (confirm path)', fusionSql(), [
      { lambda: { functionArn: this.fusion.fn.functionArn } },
    ]);
    this.fusion.fn.addPermission('InvokeFromIotRule', {
      principal: new ServicePrincipal('iot.amazonaws.com'),
      sourceArn: fusionRule.attrArn,
      sourceAccount: this.account,
    });

    // One carriageway always lands on one shard (in-memory flow windows stay consistent).
    const byCarriageway = '${topic(4)}#${topic(5)}';
    rule('TelemetryStreamRule', 'Telemetry to Kinesis (flow path and lake)', archiveSql(topicFilters.allTel), [toStream(byCarriageway)]);
    rule('ReportStreamRule', 'Hazard reports to Kinesis (lake)', archiveSql(topicFilters.allRep), [toStream(byCarriageway)]);
    rule('HazardArchiveRule', 'Retained hazard bands to Kinesis (lake)', archiveSql(topicFilters.allHaz), [toStream('${newuuid()}')]);
    rule('LatencyArchiveRule', 'Latency samples to Kinesis (lake)', archiveSql(topicFilters.allLat), [toStream('${newuuid()}')]);
    rule('OpsArchiveRule', 'Incident feed to Kinesis (lake)', archiveSql(topicFilters.ops), [toStream('${newuuid()}')]);
    for (const path of ['FAST', 'CONFIRM'] as const) {
      rule(`Latency${path === 'FAST' ? 'Fast' : 'Confirm'}MetricRule`, `${path} alert latency samples to CloudWatch`, latencySql(path), [
        {
          cloudwatchMetric: {
            metricNamespace: LATENCY_NAMESPACE,
            metricName: latencyMetricName(path),
            metricValue: '${latencyMs}',
            metricUnit: 'Milliseconds',
            roleArn: rulesRole.roleArn,
          },
        },
      ]);
    }

    // ---------------------------------------------------------------- lake (Firehose from the stream)
    const firehoseLogs = new LogGroup(this, 'ArchiveLogs', { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
    const firehoseLogStream = new LogStream(this, 'ArchiveLogStream', { logGroup: firehoseLogs, removalPolicy: RemovalPolicy.DESTROY });
    const firehoseRole = new Role(this, 'ArchiveRole', {
      assumedBy: new ServicePrincipal('firehose.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': this.account } } }),
      description: 'Firehose: read the pipeline stream, write the lake bucket and its own delivery error log',
      inlinePolicies: {
        Archive: new PolicyDocument({
          statements: [
            new PolicyStatement({
              sid: 'ReadStream',
              actions: ['kinesis:DescribeStream', 'kinesis:DescribeStreamSummary', 'kinesis:GetShardIterator', 'kinesis:GetRecords', 'kinesis:ListShards'],
              resources: [this.stream.streamArn],
            }),
            new PolicyStatement({
              sid: 'WriteLake',
              actions: ['s3:AbortMultipartUpload', 's3:GetBucketLocation', 's3:GetObject', 's3:ListBucket', 's3:ListBucketMultipartUploads', 's3:PutObject'],
              resources: [this.lake.bucketArn, this.lake.arnForObjects('*')],
            }),
            new PolicyStatement({
              effect: Effect.ALLOW,
              sid: 'DeliveryErrors',
              actions: ['logs:PutLogEvents'],
              resources: [`${firehoseLogs.logGroupArn}:log-stream:${firehoseLogStream.logStreamName}`],
            }),
          ],
        }),
      },
    });
    acknowledge(firehoseRole, {
      id: 'AwsSolutions-IAM5',
      reason: 'Firehose writes objects under time-partitioned keys (raw/dt=.../hr=.../) generated at delivery time, so the lake bucket needs an object wildcard; the role is limited to this one bucket.',
    });
    const archive = new CfnDeliveryStream(this, 'Archive', {
      deliveryStreamType: 'KinesisStreamAsSource',
      kinesisStreamSourceConfiguration: { kinesisStreamArn: this.stream.streamArn, roleArn: firehoseRole.roleArn },
      extendedS3DestinationConfiguration: {
        bucketArn: this.lake.bucketArn,
        roleArn: firehoseRole.roleArn,
        prefix: `${LAKE_PREFIX}dt=!{timestamp:yyyy-MM-dd}/hr=!{timestamp:HH}/`,
        errorOutputPrefix: 'errors/!{firehose:error-output-type}/dt=!{timestamp:yyyy-MM-dd}/',
        bufferingHints: { intervalInSeconds: 60, sizeInMBs: 5 },
        compressionFormat: 'GZIP',
        // One JSON object per line, so Athena (M6) can read the lake directly.
        processingConfiguration: { enabled: true, processors: [{ type: 'AppendDelimiterToRecord' }] },
        cloudWatchLoggingOptions: { enabled: true, logGroupName: firehoseLogs.logGroupName, logStreamName: firehoseLogStream.logStreamName },
      },
    });
    archive.node.addDependency(firehoseRole);
    acknowledge(archive, {
      id: 'AwsSolutions-KDF1',
      reason:
        'Firehose server-side encryption is not supported with a Kinesis stream source; data is encrypted at rest in the stream (aws/kinesis key) and in the lake (SSE-S3), and in transit with TLS.',
    });

    new CfnOutput(this, 'LakeBucketName', { value: this.lake.bucketName });
    new CfnOutput(this, 'StreamName', { value: this.stream.streamName });
    new CfnOutput(this, 'EventBusName', { value: this.bus.eventBusName });
    new CfnOutput(this, 'RuleErrorLogGroup', { value: ruleErrors.logGroupName });
    new CfnOutput(this, 'FusionFunctionName', { value: this.fusion.fn.functionName });
  }
}
