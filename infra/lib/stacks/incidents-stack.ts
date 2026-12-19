/**
 * KkIncidents: operator identity, alerting and the incident workflow (plan §8).
 *
 *   fusion/flow --PutEvents--> bus kavach-events --rule IncidentOpened--> IncidentWorkflow (Standard):
 *     Record (Incidents row, conditional: one workflow per hazard) -> OPEN on kk/v1/ops/incidents
 *     -> EmailOpen (SNS kavach-incident-alerts) -> Lifecycle (Parallel):
 *        A: AwaitAck (waitForTaskToken, 120 s); timeout -> Escalate (ESCALATED event) -> EmailEscalated
 *        B: monitor loop: Wait 15 s -> Check (fused hazard state; suspected-accident rule)
 *           accident -> EmailAccident (officer) -> AwaitOfficer (waitForTaskToken, 90 s)
 *                    -> Dispatch (by officer, or auto on timeout) -> EmailDispatch -> loop
 *           cleared (cap 2 h) -> Close (after-action summary s3://assets/incidents/{id}.json, CLOSED event)
 *   POST /v1/incidents/{id}/ack (Cognito JWT, group "operators") -> SendTaskSuccess
 *   GET /v1/incidents (public, read-only)
 * The HTTP routes are attached in KkApi (one API, one stage).
 *
 * Operators: Cognito User Pool with email sign-in, no self sign-up, one group "operators". Users
 * are created by an administrator (Cognito emails a temporary password).
 */
import { ArnFormat, CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import {
  AccountRecovery,
  CfnUserPoolGroup,
  FeaturePlan,
  Mfa,
  UserPool,
  UserPoolClient,
  UserPoolEmail,
} from 'aws-cdk-lib/aws-cognito';
import { EventBus, Rule } from 'aws-cdk-lib/aws-events';
import { SfnStateMachine } from 'aws-cdk-lib/aws-events-targets';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import {
  Chain,
  Choice,
  Condition,
  DefinitionBody,
  IntegrationPattern,
  JsonPath,
  LogLevel,
  Parallel,
  Pass,
  Result,
  StateMachine,
  StateMachineType,
  Succeed,
  TaskInput,
  Timeout,
  Wait,
  WaitTime,
} from 'aws-cdk-lib/aws-stepfunctions';
import { LambdaInvoke, SnsPublish } from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { topicFilters } from '@kk/core/protocol';
import type { Construct } from 'constructs';
import { KkFunction } from '../kk-function.js';
import { NAG_REASONS, acknowledge } from '../nag.js';
import type { DataStack } from './data-stack.js';
import { EVENT_BUS_NAME } from './pipeline-stack.js';
import type { RealtimeStack } from './realtime-stack.js';

export interface IncidentsStackProps extends StackProps {
  data: DataStack;
  realtime: RealtimeStack;
  /** Amplify branch URL; emails link to {webOrigin}/control. */
  webOrigin: string;
  /** Email addresses subscribed to the alert topic (each must confirm the SNS subscription). */
  alertEmails: string[];
}

export const INCIDENT_WORKFLOW_NAME = 'IncidentWorkflow';
export const ALERT_TOPIC_NAME = 'kavach-incident-alerts';
export const OPERATORS_GROUP = 'operators';
/** Same values as services/src/lib/incident-model.ts (asserted in the tests). */
export const ACK_TIMEOUT = Duration.seconds(120);
export const MONITOR_INTERVAL = Duration.seconds(15);
/** Officer's window for a suspected accident (fusion.accidentAckTimeoutS). */
export const ACCIDENT_ACK_TIMEOUT = Duration.seconds(90);
export const INCIDENT_REPORT_PREFIX = 'incidents/';
/** Matches services/src/lib/incidents.ts (EVENT_SOURCE, INCIDENT_OPENED). */
export const INCIDENT_EVENT_SOURCE = 'kohra-kavach.fusion';
export const INCIDENT_OPENED = 'IncidentOpened';

export class IncidentsStack extends Stack {
  readonly userPool: UserPool;
  readonly userPoolClient: UserPoolClient;
  readonly alerts: Topic;
  readonly workflow: StateMachine;
  readonly listIncidents: KkFunction;
  readonly ackIncident: KkFunction;

  constructor(scope: Construct, id: string, props: IncidentsStackProps) {
    super(scope, id, props);
    const { tables, assets } = props.data;
    const incidents = tables.incidents;
    const opsTopicArn = `arn:${this.partition}:iot:${this.region}:${this.account}:topic/${topicFilters.ops}`;
    // Named state machine, so the task Lambdas can be granted SendTaskSuccess without a dependency cycle.
    const workflowArn = this.formatArn({ service: 'states', resource: 'stateMachine', resourceName: INCIDENT_WORKFLOW_NAME, arnFormat: ArnFormat.COLON_RESOURCE_NAME });
    const controlRoomUrl = `${props.webOrigin}/control`;

    // ---------------------------------------------------------------- operators (Cognito)
    this.userPool = new UserPool(this, 'Operators', {
      userPoolName: 'kohra-kavach-operators',
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: true }, fullname: { required: false, mutable: true } },
      passwordPolicy: { minLength: 12, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: true, tempPasswordValidity: Duration.days(7) },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      mfa: Mfa.OFF,
      featurePlan: FeaturePlan.LITE,
      email: UserPoolEmail.withCognito(),
      userInvitation: {
        emailSubject: 'Kohra Kavach Control Room: your operator account',
        emailBody:
          'You have been added as a Kohra Kavach Control Room operator.<br/><br/>Sign-in email: {username}<br/>Temporary password: {####}<br/><br/>Open the Control Room, choose "Operator sign in" and set a new password on first sign-in.',
      },
      deletionProtection: false,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    acknowledge(
      this.userPool,
      { id: 'AwsSolutions-COG2', reason: 'Hackathon demo pool with administrator-created operator accounts only (no self sign-up, 12+ character complex passwords). MFA would be required before real operations.' },
      { id: 'AwsSolutions-COG3', reason: 'Threat protection (advanced security) needs the paid Plus feature plan; the pool has no self sign-up and only administrator-created users.' },
      { id: 'AwsSolutions-COG8', reason: 'Lite feature plan (free) on purpose: a handful of administrator-created operator accounts; Plus-tier threat protection is a paid per-user feature not justified for the demo.' },
    );
    new CfnUserPoolGroup(this, 'OperatorsGroup', {
      userPoolId: this.userPool.userPoolId,
      groupName: OPERATORS_GROUP,
      description: 'Control Room operators: may acknowledge incidents',
    });
    this.userPoolClient = this.userPool.addClient('WebClient', {
      userPoolClientName: 'kohra-kavach-web',
      generateSecret: false,
      authFlows: { userPassword: true, userSrp: true },
      preventUserExistenceErrors: true,
      idTokenValidity: Duration.hours(1),
      accessTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.hours(12),
      enableTokenRevocation: true,
    });

    // ---------------------------------------------------------------- alerts (SNS email)
    this.alerts = new Topic(this, 'Alerts', {
      topicName: ALERT_TOPIC_NAME,
      displayName: 'Kohra Kavach',
      enforceSSL: true,
    });
    for (const email of props.alertEmails) this.alerts.addSubscription(new EmailSubscription(email));
    acknowledge(this.alerts, {
      id: 'AwsSolutions-SNS2',
      reason: 'Alerts carry only road, chainage and vehicle counts (no personal data) and are delivered as plain email anyway; publishing is SSL-only (SNS3). A KMS key would add cost without protecting anything.',
    });

    // ---------------------------------------------------------------- task Lambdas
    const steps = new KkFunction(this, 'IncidentSteps', {
      entry: 'services/src/workflows/incident-steps.ts',
      serviceName: 'kk-incident-steps',
      description: 'IncidentWorkflow tasks: record, await ack, escalate, check hazard, close with after-action summary',
      memorySize: 512,
      timeout: Duration.seconds(15),
      environment: {
        INCIDENTS_TABLE: incidents.tableName,
        HAZARDS_TABLE: tables.hazards.tableName,
        ASSETS_BUCKET: assets.bucketName,
        IOT_ENDPOINT: props.realtime.iotEndpoint,
        CONTROL_ROOM_URL: controlRoomUrl,
      },
    });
    steps.addToRolePolicy(new PolicyStatement({ sid: 'IncidentRows', actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'], resources: [incidents.tableArn] }));
    steps.addToRolePolicy(new PolicyStatement({ sid: 'ReadHazardState', actions: ['dynamodb:GetItem'], resources: [tables.hazards.tableArn] }));
    steps.addToRolePolicy(new PolicyStatement({ sid: 'WriteAfterActionReport', actions: ['s3:PutObject'], resources: [assets.arnForObjects(`${INCIDENT_REPORT_PREFIX}*`)] }));
    steps.addToRolePolicy(new PolicyStatement({ sid: 'PublishIncidentEvents', actions: ['iot:Publish'], resources: [opsTopicArn] }));
    steps.addToRolePolicy(new PolicyStatement({ sid: 'ResumeOwnWorkflow', actions: ['states:SendTaskSuccess'], resources: [workflowArn] }));
    acknowledge(steps.role, {
      id: 'AwsSolutions-IAM5',
      reason: `${NAG_REASONS.xray} s3:PutObject is limited to the incidents/ prefix of the assets bucket (one object per incident id).`,
    });

    this.listIncidents = new KkFunction(this, 'ListIncidents', {
      entry: 'services/src/api/incidents.ts',
      serviceName: 'kk-api-incidents',
      description: 'GET /v1/incidents: recent incidents, public read-only',
      environment: { INCIDENTS_TABLE: incidents.tableName },
    });
    this.listIncidents.addToRolePolicy(new PolicyStatement({ sid: 'ScanIncidents', actions: ['dynamodb:Scan'], resources: [incidents.tableArn] }));

    this.ackIncident = new KkFunction(this, 'AckIncident', {
      entry: 'services/src/api/incident-ack.ts',
      serviceName: 'kk-api-incident-ack',
      description: 'POST /v1/incidents/{id}/ack: operator acknowledgement (Cognito JWT, operators group)',
      environment: { INCIDENTS_TABLE: incidents.tableName, IOT_ENDPOINT: props.realtime.iotEndpoint },
    });
    this.ackIncident.addToRolePolicy(new PolicyStatement({ sid: 'IncidentRows', actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'], resources: [incidents.tableArn] }));
    this.ackIncident.addToRolePolicy(new PolicyStatement({ sid: 'ResumeWorkflow', actions: ['states:SendTaskSuccess'], resources: [workflowArn] }));
    this.ackIncident.addToRolePolicy(new PolicyStatement({ sid: 'PublishIncidentEvents', actions: ['iot:Publish'], resources: [opsTopicArn] }));

    // ---------------------------------------------------------------- state machine
    const invoke = (id: string, comment: string, payload: Record<string, unknown>, resultPath: string) => {
      const task = new LambdaInvoke(this, id, {
        comment,
        lambdaFunction: steps.fn,
        payload: TaskInput.fromObject(payload),
        payloadResponseOnly: true,
        resultPath,
      });
      task.addRetry({ errors: ['Lambda.TooManyRequestsException', 'Lambda.ServiceException', 'Lambda.AWSLambdaException', 'Lambda.SdkClientException'], interval: Duration.seconds(2), backoffRate: 2, maxAttempts: 4 });
      return task;
    };
    const email = (id: string, comment: string, from: string) =>
      new SnsPublish(this, id, {
        comment,
        topic: this.alerts,
        subject: JsonPath.stringAt(`${from}.subject`),
        message: TaskInput.fromJsonPathAt(`${from}.message`),
        resultPath: JsonPath.DISCARD,
      });
    const incidentId = JsonPath.stringAt('$.rec.incidentId');

    const recordTask = invoke('Record', 'Incidents row (one per hazard) and OPEN event', { action: 'record', detail: JsonPath.objectAt('$.detail') }, '$.rec');
    const duplicate = new Succeed(this, 'AlreadyHandled', { comment: 'Another workflow already owns this hazard' });
    const emailOpen = email('EmailOpen', 'Operator email: new incident', '$.rec.alert');

    const awaitAck = new LambdaInvoke(this, 'AwaitAck', {
      comment: `Wait up to ${ACK_TIMEOUT.toSeconds()} s for POST /v1/incidents/{id}/ack (SendTaskSuccess)`,
      lambdaFunction: steps.fn,
      integrationPattern: IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: TaskInput.fromObject({ action: 'awaitAck', incidentId, taskToken: JsonPath.taskToken }),
      taskTimeout: Timeout.duration(ACK_TIMEOUT),
      resultPath: '$.ack',
    });
    const escalateTask = invoke('Escalate', 'OPEN -> ESCALATED (only if still OPEN) and event', { action: 'escalate', incidentId }, '$.esc');
    const emailEscalated = email('EmailEscalated', 'Operator email: escalation', '$.esc.alert');

    const startMonitor = new Pass(this, 'StartMonitor', { result: Result.fromObject({ loops: 0, peakVehicles: 0 }), resultPath: '$.mon' });
    const wait = new Wait(this, 'MonitorWait', { time: WaitTime.duration(MONITOR_INTERVAL) });
    const checkTask = invoke(
      'CheckHazard',
      'Read the fused hazard: cleared yet? suspected accident?',
      {
        action: 'check',
        incidentId,
        hazardId: JsonPath.stringAt('$.rec.hazardId'),
        corridor: JsonPath.stringAt('$.rec.corridor'),
        cw: JsonPath.stringAt('$.rec.cw'),
        loops: JsonPath.numberAt('$.mon.loops'),
        peakVehicles: JsonPath.numberAt('$.mon.peakVehicles'),
      },
      '$.mon',
    );
    const closeTask = invoke(
      'Close',
      'After-action summary to S3 and CLOSED event',
      { action: 'close', incidentId, cleared: JsonPath.stringAt('$.mon.cleared'), peakVehicles: JsonPath.numberAt('$.mon.peakVehicles') },
      '$.closed',
    );
    const done = new Succeed(this, 'Closed');

    // Suspected accident: officer email -> acknowledge (or timeout) -> dispatch request email.
    const emailAccident = email('EmailAccident', 'Officer email: suspected accident', '$.mon.accidentAlert');
    const awaitOfficer = new LambdaInvoke(this, 'AwaitOfficer', {
      comment: `Wait up to ${ACCIDENT_ACK_TIMEOUT.toSeconds()} s for the officer to acknowledge the suspected accident`,
      lambdaFunction: steps.fn,
      integrationPattern: IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      payload: TaskInput.fromObject({ action: 'awaitOfficer', incidentId, taskToken: JsonPath.taskToken }),
      taskTimeout: Timeout.duration(ACCIDENT_ACK_TIMEOUT),
      resultPath: JsonPath.DISCARD,
    });
    const dispatchOfficer = invoke('DispatchAfterAck', 'Officer acknowledged: request fire brigade and ambulance', { action: 'dispatch', incidentId, by: 'officer' }, '$.disp');
    const dispatchAuto = invoke('DispatchAuto', 'No acknowledgement in time: request fire brigade and ambulance automatically', { action: 'dispatch', incidentId, by: 'auto' }, '$.disp');
    const emailDispatch = email('EmailDispatch', 'Dispatch request email (demo routing to the alert inbox)', '$.disp.alert');
    awaitOfficer.addCatch(dispatchAuto, { errors: ['States.ALL'], resultPath: '$.officerError' });
    awaitOfficer.next(dispatchOfficer);
    const dispatched = new Choice(this, 'Dispatched?').when(Condition.booleanEquals('$.disp.dispatched', true), emailDispatch.next(wait)).otherwise(wait);
    dispatchOfficer.next(dispatched);
    dispatchAuto.next(dispatched);

    const monitor = Chain.start(startMonitor)
      .next(wait)
      .next(checkTask)
      .next(
        new Choice(this, 'Cleared?')
          .when(Condition.booleanEquals('$.mon.done', true), closeTask.next(done))
          .when(Condition.booleanEquals('$.mon.accidentNew', true), emailAccident.next(awaitOfficer))
          .otherwise(wait),
      );

    const ackDone = new Succeed(this, 'AckSettled', { comment: 'Acknowledged or escalated' });
    awaitAck.addCatch(escalateTask, { errors: ['States.ALL'], resultPath: '$.ackError' });
    awaitAck.next(ackDone);
    escalateTask.next(new Choice(this, 'Escalated?').when(Condition.booleanEquals('$.esc.escalated', true), emailEscalated.next(ackDone)).otherwise(ackDone));

    const lifecycle = new Parallel(this, 'Lifecycle', {
      comment: 'Acknowledge-or-escalate runs alongside the monitor (so a suspected accident is caught at once)',
      resultPath: JsonPath.DISCARD,
    })
      .branch(awaitAck)
      .branch(monitor);

    const definition = Chain.start(recordTask).next(
      new Choice(this, 'Duplicate?')
        .when(Condition.booleanEquals('$.rec.duplicate', true), duplicate)
        .otherwise(emailOpen.next(lifecycle)),
    );

    this.workflow = new StateMachine(this, 'Workflow', {
      stateMachineName: INCIDENT_WORKFLOW_NAME,
      comment: 'Kohra Kavach incident workflow (plan §8): alert, acknowledge or escalate, monitor, close',
      stateMachineType: StateMachineType.STANDARD,
      definitionBody: DefinitionBody.fromChainable(definition),
      timeout: Duration.hours(3),
      tracingEnabled: true,
      logs: {
        destination: new LogGroup(this, 'WorkflowLogs', { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
        level: LogLevel.ALL,
        includeExecutionData: false,
      },
    });
    acknowledge(this.workflow, {
      id: 'AwsSolutions-IAM5',
      reason:
        'Generated by CDK for the state machine: lambda:InvokeFunction on the incident task function and its versions (<arn>:*), sns:Publish on the alert topic, X-Ray and CloudWatch Logs delivery (no resource-level permissions).',
    });

    // ---------------------------------------------------------------- trigger
    const bus = EventBus.fromEventBusName(this, 'Bus', EVENT_BUS_NAME);
    new Rule(this, 'IncidentOpenedRule', {
      description: 'IncidentOpened (fusion/flow) -> IncidentWorkflow; the workflow dedupes per hazard',
      eventBus: bus,
      eventPattern: { source: [INCIDENT_EVENT_SOURCE], detailType: [INCIDENT_OPENED] },
      targets: [new SfnStateMachine(this.workflow, { retryAttempts: 4, maxEventAge: Duration.hours(1) })],
    });

    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new CfnOutput(this, 'AlertTopicArn', { value: this.alerts.topicArn });
    new CfnOutput(this, 'IncidentWorkflowArn', { value: this.workflow.stateMachineArn });
    new CfnOutput(this, 'IncidentStepsFunctionName', { value: steps.fn.functionName });
  }
}
