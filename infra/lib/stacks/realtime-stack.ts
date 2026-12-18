/**
 * KkRealtime: anonymous driver identities (Cognito Identity Pool, guests only, enhanced flow) with
 * topic-scoped AWS IoT Core permissions, and the account's IoT data endpoint for the web config.
 * Guests need only the IAM role (no IoT policy attachment for unauthenticated identities).
 */
import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnIdentityPool, CfnIdentityPoolRoleAttachment } from 'aws-cdk-lib/aws-cognito';
import { FederatedPrincipal, PolicyDocument, PolicyStatement, Role } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { AwsCustomResource, AwsCustomResourcePolicy, PhysicalResourceId, type AwsSdkCall } from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import { guestIotStatements, guestWildcardArns } from '../iot-policy.js';
import { NAG_REASONS, acknowledge } from '../nag.js';

export class RealtimeStack extends Stack {
  readonly identityPoolId: string;
  readonly iotEndpoint: string;
  readonly guestRole: Role;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const pool = new CfnIdentityPool(this, 'GuestIdentityPool', {
      identityPoolName: 'kohra_kavach_guests',
      allowUnauthenticatedIdentities: true,
      allowClassicFlow: false,
    });
    acknowledge(pool, {
      id: 'AwsSolutions-COG7',
      reason:
        'Drivers use the app without accounts (privacy, plan §10). Unauthenticated identities receive only GuestRole: IoT connect as their own identity id and kk/v1 topic access, no retained publishes, no other AWS service.',
    });

    const iotArnPrefix = `arn:${this.partition}:iot:${this.region}:${this.account}`;
    this.guestRole = new Role(this, 'GuestRole', {
      description: 'Anonymous Kohra Kavach drivers: MQTT over WSS on kk/v1 topics only, never retained publishes',
      assumedBy: new FederatedPrincipal(
        'cognito-identity.amazonaws.com',
        {
          StringEquals: { 'cognito-identity.amazonaws.com:aud': pool.ref },
          'ForAnyValue:StringLike': { 'cognito-identity.amazonaws.com:amr': 'unauthenticated' },
        },
        'sts:AssumeRoleWithWebIdentity',
      ),
      inlinePolicies: { GuestIot: new PolicyDocument({ statements: guestIotStatements(iotArnPrefix) }) },
    });
    acknowledge(
      this.guestRole,
      ...guestWildcardArns(iotArnPrefix).map((arn) => ({
        id: `AwsSolutions-IAM5[Resource::${arn}]`,
        reason:
          'Topic wildcards cover only the dynamic {corridor}/{cw}/{band} (or session id) segments under fixed kk/v1/<kind>/ prefixes; this is the narrowest grant possible for per-band topics (plan §5.1).',
      })),
    );

    new CfnIdentityPoolRoleAttachment(this, 'GuestRoleAttachment', {
      identityPoolId: pool.ref,
      roles: { unauthenticated: this.guestRole.roleArn },
    });

    const describeEndpoint: AwsSdkCall = {
      service: 'Iot',
      action: 'describeEndpoint',
      parameters: { endpointType: 'iot:Data-ATS' },
      physicalResourceId: PhysicalResourceId.of('iot-data-ats-endpoint'),
    };
    const endpointLookup = new AwsCustomResource(this, 'IotDataEndpoint', {
      resourceType: 'Custom::IotDataEndpoint',
      onCreate: describeEndpoint,
      onUpdate: describeEndpoint,
      policy: AwsCustomResourcePolicy.fromStatements([
        new PolicyStatement({ actions: ['iot:DescribeEndpoint'], resources: ['*'] }),
      ]),
      installLatestAwsSdk: false,
      logGroup: new LogGroup(this, 'IotDataEndpointLogs', {
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    acknowledge(endpointLookup, { id: 'AwsSolutions-IAM5[Resource::*]', reason: NAG_REASONS.iotDescribeEndpoint });
    // The SDK call runs in a CDK-managed singleton provider function; find it through its role.
    const providerRole = endpointLookup.grantPrincipal;
    const providerFn = Construct.isConstruct(providerRole) ? providerRole.node.scope : undefined;
    if (!providerFn) throw new Error('AwsCustomResource provider function not found');
    acknowledge(
      providerFn,
      { id: 'AwsSolutions-L1', reason: NAG_REASONS.cdkProviderRuntime },
      {
        id: 'AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]',
        reason: NAG_REASONS.cdkProviderManagedPolicy,
      },
    );

    this.identityPoolId = pool.ref;
    this.iotEndpoint = endpointLookup.getResponseField('endpointAddress');

    new CfnOutput(this, 'IdentityPoolId', { value: this.identityPoolId });
    new CfnOutput(this, 'Region', { value: this.region });
    new CfnOutput(this, 'IotEndpoint', { value: this.iotEndpoint });
    new CfnOutput(this, 'GuestRoleArn', { value: this.guestRole.roleArn });
  }
}
