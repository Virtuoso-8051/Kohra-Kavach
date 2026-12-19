import { describe, expect, it } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { COMPUTE_ROUTE_THROTTLE, DEMO_KEY_HEADER } from '../lib/stacks/api-stack.js';
import { MAX_MAP_CONCURRENCY, RUNS_PER_BATCH, mapConcurrency } from '../lib/stacks/workflows-stack.js';
import { DEMO_KEY_HEADER as SERVICE_DEMO_KEY_HEADER } from '../../services/src/lib/workflows.js';
import { buildTestApp, type Resources } from './helpers.js';

const { stacks } = buildTestApp();
const t = Template.fromStack(stacks.workflows);
const api = Template.fromStack(stacks.api);
const pipeline = Template.fromStack(stacks.pipeline);

type Statement = { Sid?: string; Action: string | string[]; Resource: unknown; Condition?: unknown };
function statementsOf(template: Template, rolePrefix: string): Statement[] {
  const policies = template.findResources('AWS::IAM::Policy') as Resources;
  return Object.entries(policies)
    .filter(([id]) => id.startsWith(rolePrefix))
    .flatMap(([, p]) => (p.Properties?.PolicyDocument as { Statement: Statement[] }).Statement);
}
const actionsOf = (template: Template, rolePrefix: string) => statementsOf(template, rolePrefix).flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

function definitionOf(prefix: string): Record<string, unknown> {
  const sms = t.findResources('AWS::StepFunctions::StateMachine') as Resources;
  const [, sm] = Object.entries(sms).find(([id]) => id.startsWith(prefix))!;
  const def = sm.Properties?.DefinitionString as { 'Fn::Join': [string, unknown[]] };
  const text = def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
  return JSON.parse(text) as Record<string, unknown>;
}

describe('KkWorkflows', () => {
  it('sizes the Distributed Map from the Lambda quota, leaving room for the real-time path', () => {
    expect(mapConcurrency(10)).toBe(8);
    expect(mapConcurrency(400)).toBe(MAX_MAP_CONCURRENCY);
    expect(mapConcurrency(5)).toBe(3);
    expect(mapConcurrency(1)).toBe(1);
    expect(stacks.workflows.maxConcurrency).toBe(8);
  });

  it('runs the Monte Carlo as Standard + Distributed Map with explicit concurrency, batching and throttle retries', () => {
    const def = definitionOf('MonteCarlo') as { StartAt: string; States: Record<string, Record<string, unknown>> };
    expect(def.StartAt).toBe('Prepare');
    const map = def.States.SimBatches as {
      MaxConcurrency: number;
      ItemBatcher: { MaxItemsPerBatch: number };
      ItemReader: { ReaderConfig: { InputType: string }; Parameters: Record<string, unknown> };
      ResultWriter: { Parameters: { Prefix: string }; WriterConfig: unknown };
      ItemProcessor: { ProcessorConfig: unknown; States: Record<string, { Retry: Array<{ ErrorEquals: string[]; BackoffRate: number; MaxAttempts: number }> }> };
      ToleratedFailurePercentage: number;
      Next: string;
    };
    expect(map.MaxConcurrency).toBe(8);
    expect(map.ItemBatcher).toEqual({ MaxItemsPerBatch: RUNS_PER_BATCH });
    expect(map.ItemReader.ReaderConfig).toEqual({ InputType: 'JSON' });
    expect(map.ItemReader.Parameters['Key.$']).toBe('$.prepared.key');
    expect(map.ResultWriter.Parameters.Prefix).toBe('montecarlo/map');
    expect(map.ResultWriter.WriterConfig).toEqual({ OutputType: 'JSONL', Transformation: 'FLATTEN' });
    expect(map.ItemProcessor.ProcessorConfig).toEqual({ Mode: 'DISTRIBUTED', ExecutionType: 'EXPRESS' });
    expect(map.ToleratedFailurePercentage).toBe(5);
    expect(map.Next).toBe('Aggregate');
    const retry = map.ItemProcessor.States.RunBatch!.Retry[0]!;
    expect(retry.ErrorEquals).toContain('Lambda.TooManyRequestsException');
    expect(retry.BackoffRate).toBe(2);
    expect(retry.MaxAttempts).toBeGreaterThanOrEqual(5);
    // every failure ends in the Runs-table FAILED update and the lock release
    for (const name of ['Prepare', 'SimBatches', 'Aggregate']) {
      expect((def.States[name] as { Catch: Array<{ Next: string }> }).Catch[0]!.Next).toBe('McMarkFailed');
    }
    expect(def.States.McMarkFailed).toMatchObject({ Resource: expect.stringContaining('dynamodb:updateItem'), Next: 'McReleaseLock' });
  });

  it('runs the Ghost Fleet scenario as Fleet -> Report with a failure branch and no blind retries', () => {
    const def = definitionOf('Scenario') as { StartAt: string; States: Record<string, Record<string, unknown>> };
    expect(def.StartAt).toBe('RunFleet');
    const fleet = def.States.RunFleet as { Next: string; Retry: Array<{ ErrorEquals: string[] }>; TimeoutSeconds: number };
    expect(fleet.Next).toBe('Report');
    expect(fleet.Retry).toHaveLength(1);
    expect(fleet.Retry[0]!.ErrorEquals).toEqual(['Lambda.TooManyRequestsException']);
    expect(fleet.TimeoutSeconds).toBe(960);
  });

  it('uses Standard state machines with X-Ray, full logging and timeouts', () => {
    const sms = Object.values(t.findResources('AWS::StepFunctions::StateMachine') as Resources);
    expect(sms).toHaveLength(2);
    for (const sm of sms) {
      expect(sm.Properties).toMatchObject({
        StateMachineType: 'STANDARD',
        TracingConfiguration: { Enabled: true },
        LoggingConfiguration: { Level: 'ALL', IncludeExecutionData: false },
      });
    }
  });

  it('sizes the Lambdas for their jobs (nodejs22.x arm64, X-Ray)', () => {
    const fns = Object.values(t.findResources('AWS::Lambda::Function') as Resources).filter((f) => f.Properties?.Runtime === 'nodejs22.x');
    expect(fns).toHaveLength(10);
    for (const fn of fns) expect(fn.Properties).toMatchObject({ Architectures: ['arm64'], TracingConfig: { Mode: 'Active' } });
    t.hasResourceProperties('AWS::Lambda::Function', { Description: Match.stringLikeRegexp('^Monte Carlo: run one batch'), MemorySize: 1769, Timeout: 120 });
    t.hasResourceProperties('AWS::Lambda::Function', { Description: Match.stringLikeRegexp('^Ghost Fleet'), Timeout: 900 });
  });

  it('grants each function only its own data actions', () => {
    expect(actionsOf(t, 'SimBatchRole').filter((a) => !a.startsWith('xray:') && !a.startsWith('logs:'))).toEqual([]);
    const fleet = statementsOf(t, 'FleetRole').find((s) => s.Sid === 'PublishGhostTraffic')!;
    expect(fleet.Action).toBe('iot:Publish');
    expect(JSON.stringify(fleet.Resource)).toContain('topic/kk/v1/tel/*');
    expect(JSON.stringify(fleet.Resource)).toContain('topic/kk/v1/rep/*');
    expect(actionsOf(t, 'FleetRole')).not.toContain('iot:RetainPublish');
    expect(actionsOf(t, 'StartMonteCarloRole')).toEqual(expect.arrayContaining(['states:StartExecution', 'dynamodb:PutItem']));
    expect(actionsOf(t, 'StartMonteCarloRole')).not.toContain('s3:GetObject');
    expect(actionsOf(t, 'RunStatusRole')).toEqual(expect.arrayContaining(['dynamodb:GetItem', 'states:DescribeExecution', 'states:ListMapRuns', 'states:DescribeMapRun']));
    expect(actionsOf(t, 'RunStatusRole')).not.toContain('dynamodb:PutItem');
    const result = statementsOf(t, 'RunResultRole').find((s) => s.Sid === 'ReadResult')!;
    expect(result.Action).toBe('s3:GetObject');
    expect(JSON.stringify(result.Resource)).toContain('/results/*');
    for (const s of statementsOf(t, '')) {
      for (const a of Array.isArray(s.Action) ? s.Action : [s.Action]) expect(a, 'no service-wide wildcards').not.toMatch(/:\*$|^\*$/);
    }
  });

  it('lets the Distributed Map start only its own child executions', () => {
    const map = statementsOf(t, 'MonteCarloDistributedMapPolicy');
    expect(map.find((s) => s.Action === 'states:StartExecution')?.Resource).toEqual({ Ref: expect.stringMatching(/^MonteCarlo/) });
  });
});

describe('KkApi compute routes', () => {
  it('throttles the two compute routes to 2 requests per minute, burst 2', () => {
    expect(COMPUTE_ROUTE_THROTTLE).toEqual({ ThrottlingRateLimit: 2 / 60, ThrottlingBurstLimit: 2 });
    const stage = Object.values(api.findResources('AWS::ApiGatewayV2::Stage') as Resources)[0]!;
    expect(stage.Properties?.RouteSettings).toEqual({
      'POST /v1/montecarlo': { ThrottlingRateLimit: 2 / 60, ThrottlingBurstLimit: 2 },
      'POST /v1/scenarios': { ThrottlingRateLimit: 2 / 60, ThrottlingBurstLimit: 2 },
    });
    // the stage is updated only after the routes it names exist
    const deps = (Object.values(api.findResources('AWS::ApiGatewayV2::Stage') as Record<string, { DependsOn?: string[] }>)[0]!.DependsOn ?? []).join(',');
    expect(deps).toContain('HttpApiPOSTv1montecarlo');
    expect(deps).toContain('HttpApiPOSTv1scenarios');
  });

  it('allows the demo key header in CORS (same name as the services)', () => {
    expect(DEMO_KEY_HEADER).toBe(SERVICE_DEMO_KEY_HEADER);
    api.hasResourceProperties('AWS::ApiGatewayV2::Api', { CorsConfiguration: { AllowHeaders: Match.arrayWith([DEMO_KEY_HEADER]) } });
  });
});

describe('KkPipeline trusts the Ghost Fleet role', () => {
  it('passes the fleet role id to fusion', () => {
    pipeline.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('^Confirm path'),
      Environment: { Variables: Match.objectLike({ GHOST_FLEET_ROLE_ID: Match.anyValue() }) },
    });
  });
});
