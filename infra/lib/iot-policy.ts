/**
 * IAM permissions of anonymous drivers (Cognito unauthenticated identities) on AWS IoT Core.
 * Built from the protocol's TOPIC_ROOT so policy and topics can't drift (plan §5, §10):
 *  - connect only with clientId = own Cognito identity id
 *  - publish rep, tel, lat (reports, telemetry, latency samples)
 *  - subscribe/receive rep, haz, tel, flow, fog and the ops incident feed
 *  - NO iot:RetainPublish: guests can never write retained hazard/flow/fog state
 */
import { TOPIC_ROOT, topicFilters } from '@kk/core/protocol';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';

/** Topic kinds guests may publish to. */
export const GUEST_PUBLISH_KINDS = ['rep', 'tel', 'lat'] as const;
/** Topic kinds guests may subscribe to and receive from. */
export const GUEST_SUBSCRIBE_KINDS = ['rep', 'haz', 'tel', 'flow', 'fog'] as const;

/** IAM policy variable resolved per caller by Cognito (the identity id, e.g. ap-south-1:uuid). */
const COGNITO_SUB = '${cognito-identity.amazonaws.com:sub}';

export interface GuestIotArns {
  connect: string[];
  publish: string[];
  subscribe: string[];
  receive: string[];
}

/** `iotArnPrefix` = arn:{partition}:iot:{region}:{account} */
export function guestIotArns(iotArnPrefix: string): GuestIotArns {
  const topic = (name: string) => `${iotArnPrefix}:topic/${name}`;
  const filter = (name: string) => `${iotArnPrefix}:topicfilter/${name}`;
  return {
    connect: [`${iotArnPrefix}:client/${COGNITO_SUB}`],
    publish: GUEST_PUBLISH_KINDS.map((k) => topic(`${TOPIC_ROOT}/${k}/*`)),
    subscribe: [...GUEST_SUBSCRIBE_KINDS.map((k) => filter(`${TOPIC_ROOT}/${k}/*`)), filter(topicFilters.ops)],
    receive: [...GUEST_SUBSCRIBE_KINDS.map((k) => topic(`${TOPIC_ROOT}/${k}/*`)), topic(topicFilters.ops)],
  };
}

export function guestIotStatements(iotArnPrefix: string): PolicyStatement[] {
  const arns = guestIotArns(iotArnPrefix);
  const allow = (sid: string, action: string, resources: string[]) =>
    new PolicyStatement({ sid, effect: Effect.ALLOW, actions: [action], resources });
  return [
    allow('GuestConnectAsOwnIdentity', 'iot:Connect', arns.connect),
    allow('GuestPublishReportsTelemetryLatency', 'iot:Publish', arns.publish),
    allow('GuestSubscribeLiveTopics', 'iot:Subscribe', arns.subscribe),
    allow('GuestReceiveLiveTopics', 'iot:Receive', arns.receive),
  ];
}

/** ARNs containing a wildcard (dynamic corridor/carriageway/band segments), for the cdk-nag review. */
export function guestWildcardArns(iotArnPrefix: string): string[] {
  const arns = guestIotArns(iotArnPrefix);
  return [...arns.publish, ...arns.subscribe, ...arns.receive].filter((a) => a.includes('*'));
}
