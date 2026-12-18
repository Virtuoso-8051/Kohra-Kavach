import { describe, expect, it } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ENVELOPE_FIELDS as SERVICE_ENVELOPE } from '../../services/src/lib/envelope.js';
import { ENVELOPE_FIELDS, fusionSql, latencySql } from '../lib/pipeline-rules.js';
import { buildTestApp, type Resources } from './helpers.js';

const { stacks } = buildTestApp();
const t = Template.fromStack(stacks.pipeline);


type Statement = { Sid?: string; Action: string | string[]; Resource: unknown; Condition?: unknown };
function statementsOf(rolePrefix: string): Statement[] {
  const policies = t.findResources('AWS::IAM::Policy') as Resources;
  return Object.entries(policies)
    .filter(([id]) => id.startsWith(rolePrefix))
    .flatMap(([, p]) => (p.Properties?.PolicyDocument as { Statement: Statement[] }).Statement);
}

describe('KkPipeline', () => {
  it('keeps rule SQL and Lambda envelope parsing in sync', () => {
    expect(ENVELOPE_FIELDS).toEqual(SERVICE_ENVELOPE);
    expect(fusionSql()).toBe(
      "SELECT *, topic() AS kkTopic, timestamp() AS kkRxMs, clientid() AS kkClientId, principal() AS kkPrincipal FROM 'kk/v1/rep/#' WHERE topic(4) <> 'smoke-test' AND topic(4) <> 'diag-test'",
    );
    expect(latencySql('FAST')).toContain("WHERE path = 'FAST'");
  });

  it('uses one provisioned, encrypted Kinesis shard (never on-demand)', () => {
    t.resourceCountIs('AWS::Kinesis::Stream', 1);
    t.hasResourceProperties('AWS::Kinesis::Stream', {
      ShardCount: 1,
      StreamModeDetails: { StreamMode: 'PROVISIONED' },
      StreamEncryption: { EncryptionType: 'KMS', KeyId: 'alias/aws/kinesis' },
    });
  });

  it('routes reports to fusion, telemetry/reports/haz/lat/ops to the stream and latency to CloudWatch', () => {
    const rules = Object.values(t.findResources('AWS::IoT::TopicRule') as Resources).map((r) => r.Properties?.TopicRulePayload as {
      Sql: string;
      Actions: Array<Record<string, { PartitionKey?: string; MetricName?: string; MetricNamespace?: string }>>;
      ErrorAction: unknown;
    });
    expect(rules).toHaveLength(8);
    for (const r of rules) expect(r.ErrorAction).toBeDefined();
    const bySql = (frag: string) => rules.filter((r) => r.Sql.includes(frag));
    expect(bySql("FROM 'kk/v1/rep/#' WHERE")[0]?.Actions[0]?.Lambda).toBeDefined();
    expect(bySql("FROM 'kk/v1/tel/#'")[0]?.Actions[0]?.Kinesis?.PartitionKey).toBe('${topic(4)}#${topic(5)}');
    for (const f of ['haz', 'lat']) expect(bySql(`SELECT *, topic() AS kkTopic, timestamp() AS kkRxMs FROM 'kk/v1/${f}/#'`)).toHaveLength(1);
    expect(bySql("FROM 'kk/v1/ops/incidents'")).toHaveLength(1);
    const metrics = rules.flatMap((r) => r.Actions.flatMap((a) => (a.CloudwatchMetric ? [a.CloudwatchMetric] : [])));
    expect(metrics.map((m) => `${m.MetricNamespace}/${m.MetricName}`).sort()).toEqual(['KohraKavach/AlertLatencyMsConfirm', 'KohraKavach/AlertLatencyMsFast']);
  });

  it('lets only IoT (from this rule) invoke fusion', () => {
    t.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'iot.amazonaws.com',
      SourceArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^FusionReportsRule'), 'Arn'] },
      SourceAccount: '264659373857',
    });
  });

  it('grants retained publishes only on the topics each function owns', () => {
    const publishes = (prefix: string) =>
      statementsOf(prefix)
        .filter((s) => [s.Action].flat().includes('iot:RetainPublish'))
        .flatMap((s) => [s.Resource].flat());
    const flat = (xs: unknown[]) => JSON.stringify(xs);
    expect(flat(publishes('FusionRole'))).toMatch(/topic\/kk\/v1\/haz\/\*/);
    expect(flat(publishes('FusionRole'))).not.toMatch(/flow|fog/);
    expect(flat(publishes('FlowRole'))).toMatch(/kk\/v1\/flow\/\*.*kk\/v1\/haz\/\*/);
    expect(flat(publishes('FogRole'))).toMatch(/kk\/v1\/fog\/\*/);
    expect(flat(publishes('FogRole'))).not.toMatch(/haz/);
    for (const prefix of ['FusionRole', 'FlowRole', 'FogRole']) {
      for (const s of statementsOf(prefix)) expect([s.Action].flat().some((a) => a.endsWith(':*') || a === '*'), `${prefix} ${s.Sid}`).toBe(false);
    }
  });

  it('archives the stream to the 14-day lake as GZIP JSON lines partitioned by dt/hr', () => {
    t.hasResourceProperties('AWS::KinesisFirehose::DeliveryStream', {
      DeliveryStreamType: 'KinesisStreamAsSource',
      ExtendedS3DestinationConfiguration: Match.objectLike({
        Prefix: 'raw/dt=!{timestamp:yyyy-MM-dd}/hr=!{timestamp:HH}/',
        CompressionFormat: 'GZIP',
        BufferingHints: { IntervalInSeconds: 60, SizeInMBs: 5 },
        ProcessingConfiguration: { Enabled: true, Processors: [{ Type: 'AppendDelimiterToRecord' }] },
      }),
    });
    t.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: Match.arrayWith([Match.objectLike({ ExpirationInDays: 14, Status: 'Enabled' })]) },
    });
  });

  it('feeds only telemetry to the flow Lambda, in ~1 s batches', () => {
    t.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      MaximumBatchingWindowInSeconds: 1,
      StartingPosition: 'LATEST',
      MaximumRecordAgeInSeconds: 300,
      BisectBatchOnFunctionError: true,
      FilterCriteria: { Filters: [{ Pattern: JSON.stringify({ data: { kkTopic: [{ prefix: 'kk/v1/tel/' }] } }) }] },
    });
  });

  it('schedules the fusion tick every minute and fog ingest every 10 minutes', () => {
    t.hasResourceProperties('AWS::Scheduler::Schedule', { ScheduleExpression: 'rate(1 minute)', Target: Match.objectLike({ Input: '{"kind":"tick"}' }) });
    t.hasResourceProperties('AWS::Scheduler::Schedule', { ScheduleExpression: 'rate(10 minutes)' });
    t.hasResourceProperties('AWS::Events::EventBus', { Name: 'kavach-events' });
  });
});
