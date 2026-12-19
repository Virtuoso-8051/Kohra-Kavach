import { describe, expect, it } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PROJECT_TAG } from '../lib/config.js';
import { ACCIDENT_ACK_TIMEOUT, ACK_TIMEOUT, ALERT_TOPIC_NAME, INCIDENT_EVENT_SOURCE, INCIDENT_OPENED, INCIDENT_REPORT_PREFIX, INCIDENT_WORKFLOW_NAME, MONITOR_INTERVAL, OPERATORS_GROUP } from '../lib/stacks/incidents-stack.js';
import { EVENT_BUS_NAME } from '../lib/stacks/pipeline-stack.js';
import * as model from '../../services/src/lib/incident-model.js';
import { EVENT_SOURCE, INCIDENT_OPENED as SERVICE_INCIDENT_OPENED } from '../../services/src/lib/incidents.js';
import { buildTestApp, type Resources } from './helpers.js';

const { stacks } = buildTestApp();
const t = Template.fromStack(stacks.incidents);
const api = Template.fromStack(stacks.api);

type Statement = { Sid?: string; Action: string | string[]; Resource: unknown };
function statementsOf(template: Template, rolePrefix: string): Statement[] {
  const policies = template.findResources('AWS::IAM::Policy') as Resources;
  return Object.entries(policies)
    .filter(([id]) => id.startsWith(rolePrefix))
    .flatMap(([, p]) => (p.Properties?.PolicyDocument as { Statement: Statement[] }).Statement);
}
const actions = (s: Statement) => (Array.isArray(s.Action) ? s.Action : [s.Action]);

interface State {
  Type: string;
  Next?: string;
  End?: boolean;
  Resource?: string;
  TimeoutSeconds?: number;
  Seconds?: number;
  Catch?: Array<{ ErrorEquals: string[]; Next: string }>;
  Choices?: Array<{ Variable: string; Next: string }>;
  Default?: string;
  Parameters?: Record<string, unknown>;
}
function definition(): { StartAt: string; States: Record<string, State> } {
  const sm = Object.values(t.findResources('AWS::StepFunctions::StateMachine') as Resources)[0]!;
  const def = sm.Properties?.DefinitionString as { 'Fn::Join': [string, unknown[]] };
  const text = def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
  return JSON.parse(text) as { StartAt: string; States: Record<string, State> };
}

describe('KkIncidents', () => {
  it('keeps infra and service constants in step', () => {
    expect(ACK_TIMEOUT.toSeconds()).toBe(model.ACK_TIMEOUT_S);
    expect(MONITOR_INTERVAL.toSeconds()).toBe(model.MONITOR_INTERVAL_S);
    expect(ACCIDENT_ACK_TIMEOUT.toSeconds()).toBe(model.ACCIDENT_ACK_TIMEOUT_S);
    expect(INCIDENT_REPORT_PREFIX).toBe(model.INCIDENT_REPORT_PREFIX);
    expect(OPERATORS_GROUP).toBe(model.OPERATORS_GROUP);
    expect(INCIDENT_EVENT_SOURCE).toBe(EVENT_SOURCE);
    expect(INCIDENT_OPENED).toBe(SERVICE_INCIDENT_OPENED);
  });

  it('has an operator user pool: email sign-in, admin-created users only, operators group, public web client', () => {
    t.hasResourceProperties('AWS::Cognito::UserPool', {
      UsernameAttributes: ['email'],
      AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
      UserPoolTier: 'LITE',
      Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 12, RequireSymbols: true }) },
    });
    t.hasResource('AWS::Cognito::UserPool', { DeletionPolicy: 'Delete' });
    t.hasResourceProperties('AWS::Cognito::UserPoolGroup', { GroupName: 'operators' });
    t.hasResourceProperties('AWS::Cognito::UserPoolClient', {
      GenerateSecret: false,
      ExplicitAuthFlows: Match.arrayWith(['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']),
      PreventUserExistenceErrors: 'ENABLED',
    });
  });

  it('sends alerts through an SSL-only SNS topic with an email subscription', () => {
    t.hasResourceProperties('AWS::SNS::Topic', { TopicName: ALERT_TOPIC_NAME });
    // Recipients come from the git-ignored infra/private/alert-emails.json, so a fresh clone has none: every subscription must still be email.
    for (const sub of Object.values(t.findResources('AWS::SNS::Subscription'))) {
      expect((sub.Properties as { Protocol: string }).Protocol).toBe('email');
    }
    t.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } })]) },
    });
  });

  it('runs a Standard IncidentWorkflow: record, email, then ack-or-escalate alongside the monitor with the accident chain', () => {
    t.hasResourceProperties('AWS::StepFunctions::StateMachine', {
      StateMachineName: INCIDENT_WORKFLOW_NAME,
      StateMachineType: 'STANDARD',
      TracingConfiguration: { Enabled: true },
    });
    const def = definition();
    expect(def.StartAt).toBe('Record');
    expect(def.States['Duplicate?']!.Choices![0]!.Next).toBe('AlreadyHandled');
    expect(def.States['Duplicate?']!.Default).toBe('EmailOpen');
    expect(def.States.EmailOpen!.Resource).toContain('sns:publish');
    expect(def.States.EmailOpen!.Next).toBe('Lifecycle');
    const lifecycle = def.States.Lifecycle as unknown as { Type: string; Branches: Array<{ StartAt: string; States: Record<string, State> }> };
    expect(lifecycle.Type).toBe('Parallel');
    const [ackBranch, monitor] = lifecycle.Branches;
    expect(ackBranch!.StartAt).toBe('AwaitAck');
    const wait = ackBranch!.States.AwaitAck!;
    expect(wait.Resource).toContain('lambda:invoke.waitForTaskToken');
    expect(wait.TimeoutSeconds).toBe(120);
    expect(wait.Parameters!.Payload).toMatchObject({ action: 'awaitAck', 'taskToken.$': '$$.Task.Token' });
    expect(wait.Catch![0]).toMatchObject({ ErrorEquals: ['States.ALL'], Next: 'Escalate' });
    expect(ackBranch!.States['Escalated?']!.Choices![0]!.Next).toBe('EmailEscalated');

    const m = monitor!.States;
    expect(monitor!.StartAt).toBe('StartMonitor');
    expect(m.MonitorWait!.Seconds).toBe(15);
    expect(m.CheckHazard!.Next).toBe('Cleared?');
    expect(m['Cleared?']!.Choices![0]!.Next).toBe('Close');
    expect(m['Cleared?']!.Choices![1]!.Next).toBe('EmailAccident');
    expect(m['Cleared?']!.Default).toBe('MonitorWait');
    expect(m.EmailAccident!.Next).toBe('AwaitOfficer');
    expect(m.AwaitOfficer!.Resource).toContain('lambda:invoke.waitForTaskToken');
    expect(m.AwaitOfficer!.TimeoutSeconds).toBe(90);
    expect(m.AwaitOfficer!.Next).toBe('DispatchAfterAck');
    expect(m.AwaitOfficer!.Catch![0]).toMatchObject({ ErrorEquals: ['States.ALL'], Next: 'DispatchAuto' });
    expect(m['Dispatched?']!.Choices![0]!.Next).toBe('EmailDispatch');
    expect(m.EmailDispatch!.Next).toBe('MonitorWait');
    expect(m.Close!.Next).toBe('Closed');
  });

  it('starts the workflow from IncidentOpened on the kavach-events bus', () => {
    t.hasResourceProperties('AWS::Events::Rule', {
      EventBusName: EVENT_BUS_NAME,
      EventPattern: { source: [INCIDENT_EVENT_SOURCE], 'detail-type': [INCIDENT_OPENED] },
      Targets: [Match.objectLike({ RetryPolicy: { MaximumRetryAttempts: 4, MaximumEventAgeInSeconds: 3600 } })],
    });
  });

  it('grants least privilege: SendTaskSuccess only on IncidentWorkflow, IoT publish only on the ops topic, no wildcard actions', () => {
    const workflowArn = 'arn:aws:states:ap-south-1:264659373857:stateMachine:IncidentWorkflow';
    for (const prefix of ['IncidentSteps', 'AckIncident', 'ListIncidents']) {
      const st = statementsOf(t, prefix);
      expect(st.length).toBeGreaterThan(0);
      for (const s of st) for (const a of actions(s)) expect(a, `${prefix} ${a}`).not.toMatch(/\*$/);
    }
    const ack = statementsOf(t, 'AckIncident');
    expect(ack.find((s) => s.Sid === 'ResumeWorkflow')).toMatchObject({ Action: 'states:SendTaskSuccess', Resource: workflowArn });
    expect(ack.find((s) => s.Sid === 'PublishIncidentEvents')?.Resource).toBe('arn:aws:iot:ap-south-1:264659373857:topic/kk/v1/ops/incidents');
    expect(statementsOf(t, 'ListIncidents').find((s) => s.Sid === 'ScanIncidents')?.Action).toBe('dynamodb:Scan');
  });

  it('tags every taggable resource', () => {
    let checked = 0;
    for (const [id, r] of Object.entries(t.toJSON().Resources as Resources)) {
      const tags = r.Properties?.Tags ?? r.Properties?.UserPoolTags;
      if (tags === undefined) continue;
      checked++;
      const ok = Array.isArray(tags)
        ? tags.some((x: { Key: string; Value: string }) => x.Key === PROJECT_TAG.key && x.Value === PROJECT_TAG.value)
        : (tags as Record<string, string>)[PROJECT_TAG.key] === PROJECT_TAG.value;
      expect(ok, `${id} (${r.Type}) is not tagged`).toBe(true);
    }
    expect(checked).toBeGreaterThan(5);
  });
});

describe('KkApi incident routes', () => {
  it('protects the ack route with the Cognito JWT authorizer and keeps the list public', () => {
    api.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
      JwtConfiguration: Match.objectLike({ Audience: Match.anyValue(), Issuer: Match.anyValue() }),
    });
    api.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /v1/incidents/{id}/ack', AuthorizationType: 'JWT' });
    const list = Object.values(api.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: 'GET /v1/incidents' } }) as Resources)[0]!;
    expect(list.Properties?.AuthorizationType ?? 'NONE').toBe('NONE');
  });
});
