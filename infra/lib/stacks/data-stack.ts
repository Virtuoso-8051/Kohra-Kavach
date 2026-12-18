/**
 * KkData: DynamoDB state tables (plan §7: on-demand, TTL on `expiresAt` in epoch seconds), the
 * private assets bucket, and the flight-recorder bucket (plan §6.11: 30-day expiry, browser POST
 * uploads from the web app only). Everything is removed with the stack.
 */
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table, type Attribute } from 'aws-cdk-lib/aws-dynamodb';
import { BlockPublicAccess, Bucket, BucketEncryption, HttpMethods, ObjectOwnership, type BucketProps } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { NAG_REASONS, acknowledge } from '../nag.js';

export interface DataStackProps extends StackProps {
  /** Web app origin (Amplify branch URL) allowed to POST recording chunks. */
  webOrigin: string;
  devOrigins: string[];
}

export interface KkTables {
  hazards: Table;
  reports: Table;
  incidents: Table;
  fog: Table;
  flow: Table;
  runs: Table;
  rateLimit: Table;
}

/** TTL attribute on every table (epoch seconds). */
export const TTL_ATTRIBUTE = 'expiresAt';

/** Recordings are kept 30 days after upload (plan §6.11), then deleted by S3. */
export const RECORDINGS_RETENTION_DAYS = 30;

/** Monte Carlo item lists and Map Run result files expire with the Runs rows (plan §7: 7 days). */
export const MONTE_CARLO_SCRATCH_DAYS = 7;

export class DataStack extends Stack {
  readonly tables: KkTables;
  readonly assets: Bucket;
  readonly recordings: Bucket;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);

    const table = (name: string, sortKey?: Attribute): Table => {
      const t = new Table(this, name, {
        partitionKey: { name: 'pk', type: AttributeType.STRING },
        ...(sortKey ? { sortKey } : {}),
        billingMode: BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: TTL_ATTRIBUTE,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      acknowledge(t, { id: 'AwsSolutions-DDB3', reason: NAG_REASONS.ddbPitr });
      new CfnOutput(this, `${name}TableName`, { value: t.tableName });
      return t;
    };

    // Key layout: services/src/lib/keys.ts
    this.tables = {
      hazards: table('Hazards', { name: 'sk', type: AttributeType.STRING }),
      reports: table('Reports'),
      incidents: table('Incidents'),
      fog: table('Fog', { name: 'sk', type: AttributeType.STRING }),
      flow: table('Flow', { name: 'sk', type: AttributeType.NUMBER }),
      runs: table('Runs'),
      rateLimit: table('RateLimit'),
    };

    const privateBucket = (name: string, extra: BucketProps): Bucket => {
      const b = new Bucket(this, name, {
        blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        encryption: BucketEncryption.S3_MANAGED,
        objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
        autoDeleteObjects: true,
        removalPolicy: RemovalPolicy.DESTROY,
        ...extra,
      });
      acknowledge(b, { id: 'AwsSolutions-S1', reason: NAG_REASONS.s3AccessLogs });
      new CfnOutput(this, `${name}BucketName`, { value: b.bucketName });
      return b;
    };

    this.assets = privateBucket('Assets', {
      lifecycleRules: [
        { id: 'abort-incomplete-uploads', abortIncompleteMultipartUploadAfter: Duration.days(1) },
        // Monte Carlo intermediates (item lists, Map Run results); results/ stay for the demo.
        { id: `expire-montecarlo-intermediates-${MONTE_CARLO_SCRATCH_DAYS}-days`, prefix: 'montecarlo/', expiration: Duration.days(MONTE_CARLO_SCRATCH_DAYS) },
      ],
    });

    this.recordings = privateBucket('Recordings', {
      lifecycleRules: [
        {
          id: `expire-after-${RECORDINGS_RETENTION_DAYS}-days`,
          expiration: Duration.days(RECORDINGS_RETENTION_DAYS),
          abortIncompleteMultipartUploadAfter: Duration.days(1),
        },
      ],
      cors: [
        {
          allowedMethods: [HttpMethods.POST],
          allowedOrigins: [props.webOrigin, ...props.devOrigins],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3600,
        },
      ],
    });
  }
}
