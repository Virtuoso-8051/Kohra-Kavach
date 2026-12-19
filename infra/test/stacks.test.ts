import { describe, expect, it } from 'vitest';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AwsSolutionsChecks } from 'cdk-nag';
import { PROJECT_TAG } from '../lib/config.js';
import { buildTestApp, type Resources } from './helpers.js';

const { stacks } = buildTestApp();
const t = {
  data: Template.fromStack(stacks.data),
  realtime: Template.fromStack(stacks.realtime),
  maps: Template.fromStack(stacks.maps),
  web: Template.fromStack(stacks.web),
  api: Template.fromStack(stacks.api),
};
const ACCOUNT = '264659373857';
const IOT = `arn:aws:iot:ap-south-1:${ACCOUNT}`;

function resourcesOf(template: Template, type: string): Resources {
  return template.findResources(type) as Resources;
}

function only<T>(record: Record<string, T>): T {
  const values = Object.values(record);
  expect(values).toHaveLength(1);
  return values[0] as T;
}

describe('environment', () => {
  it('targets ap-south-1 in the configured account', () => {
    for (const s of Object.values(stacks)) {
      expect(s.region).toBe('ap-south-1');
      expect(s.account).toBe(ACCOUNT);
    }
  });

  it('tags every taggable resource project=kohra-kavach', () => {
    let checked = 0;
    for (const template of Object.values(t)) {
      for (const [id, r] of Object.entries(template.toJSON().Resources as Resources)) {
        const tags = r.Properties?.Tags ?? r.Properties?.IdentityPoolTags;
        if (tags === undefined) continue;
        checked++;
        const ok = Array.isArray(tags)
          ? tags.some(
              (x: { Key: string; Value: string }) =>
                x.Key === PROJECT_TAG.key && x.Value === PROJECT_TAG.value,
            )
          : (tags as Record<string, string>)[PROJECT_TAG.key] === PROJECT_TAG.value;
        expect(ok, `${id} (${r.Type}) is not tagged`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('passes cdk-nag AwsSolutions with every finding fixed or acknowledged', () => {
    const pack = new AwsSolutionsChecks();
    for (const s of Object.values(stacks)) {
      const report = pack.validateScope(s);
      const details = report.violations.map(
        (v) => `${v.ruleName}: ${v.violatingResources.map((r) => r.constructPath).join(', ')}`,
      );
      expect(details, s.stackName).toEqual([]);
    }
  });
});

describe('KkData', () => {
  const tables = resourcesOf(t.data, 'AWS::DynamoDB::Table');

  it('creates the seven plan §7 tables: on-demand, TTL on expiresAt, deleted with the stack', () => {
    expect(Object.keys(tables)).toHaveLength(7);
    t.data.allResourcesProperties('AWS::DynamoDB::Table', {
      BillingMode: 'PAY_PER_REQUEST',
      TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
    });
    t.data.allResources('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Delete',
      UpdateReplacePolicy: 'Delete',
    });
  });

  it.each([
    [
      'Hazards',
      [
        ['pk', 'S'],
        ['sk', 'S'],
      ],
    ],
    ['Reports', [['pk', 'S']]],
    ['Incidents', [['pk', 'S']]],
    [
      'Fog',
      [
        ['pk', 'S'],
        ['sk', 'S'],
      ],
    ],
    [
      'Flow',
      [
        ['pk', 'S'],
        ['sk', 'N'],
      ],
    ],
    ['Runs', [['pk', 'S']]],
    ['RateLimit', [['pk', 'S']]],
  ])('%s table key schema', (name, keys) => {
    const entry = Object.entries(tables).find(([id]) => id.startsWith(name));
    expect(entry, name).toBeDefined();
    const props = entry?.[1].Properties as {
      KeySchema: { AttributeName: string }[];
      AttributeDefinitions: { AttributeName: string; AttributeType: string }[];
    };
    expect(props.KeySchema.map((k) => k.AttributeName)).toEqual(keys.map(([n]) => n));
    expect(props.AttributeDefinitions.map((a) => [a.AttributeName, a.AttributeType])).toEqual(keys);
  });

  it('keeps both buckets private, SSL-only and emptied on stack deletion', () => {
    t.data.resourceCountIs('AWS::S3::Bucket', 2);
    t.data.allResourcesProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: Match.anyValue(),
    });
    t.data.allResources('AWS::S3::Bucket', { DeletionPolicy: 'Delete' });
    t.data.resourceCountIs('Custom::S3AutoDeleteObjects', 2);
    t.data.resourceCountIs('AWS::S3::BucketPolicy', 2);
    t.data.allResourcesProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  it('expires recordings after 30 days and allows browser POSTs only from the web origins', () => {
    t.data.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: Match.arrayWith([Match.objectLike({ ExpirationInDays: 30, Status: 'Enabled' })]),
      },
      CorsConfiguration: {
        CorsRules: [
          Match.objectLike({
            AllowedMethods: ['POST'],
            AllowedOrigins: Match.arrayWith(['http://localhost:5173']),
          }),
        ],
      },
    });
  });
});

describe('KkRealtime', () => {
  it('has a guest-only identity pool with the classic flow off', () => {
    t.realtime.hasResourceProperties('AWS::Cognito::IdentityPool', {
      AllowUnauthenticatedIdentities: true,
      AllowClassicFlow: false,
    });
    const attachment = only(resourcesOf(t.realtime, 'AWS::Cognito::IdentityPoolRoleAttachment'));
    expect(Object.keys((attachment.Properties as { Roles: object }).Roles)).toEqual([
      'unauthenticated',
    ]);
  });

  it('grants guests exactly the plan §10 IoT permissions and never RetainPublish', () => {
    const roles = resourcesOf(t.realtime, 'AWS::IAM::Role');
    const guest = Object.entries(roles).find(([id]) => id.startsWith('GuestRole'))?.[1];
    const props = guest?.Properties as {
      Policies: {
        PolicyDocument: {
          Statement: { Action: string | string[]; Resource: string | string[]; Effect: string }[];
        };
      }[];
      AssumeRolePolicyDocument: { Statement: { Action: string; Condition: unknown }[] };
      ManagedPolicyArns?: unknown;
    };
    expect(props.ManagedPolicyArns).toBeUndefined();
    const statements = props.Policies.flatMap((p) => p.PolicyDocument.Statement);
    const grants = Object.fromEntries(
      statements.map((s) => [String(s.Action), [s.Resource].flat().map(String).sort()]),
    );
    expect(statements.every((s) => s.Effect === 'Allow')).toBe(true);
    expect(grants).toEqual({
      'iot:Connect': [`${IOT}:client/\${cognito-identity.amazonaws.com:sub}`],
      'iot:Publish': ['lat', 'rep', 'tel'].map((k) => `${IOT}:topic/kk/v1/${k}/*`),
      'iot:Subscribe': [
        ...['flow', 'fog', 'haz'].map((k) => `${IOT}:topicfilter/kk/v1/${k}/*`),
        `${IOT}:topicfilter/kk/v1/ops/incidents`,
        ...['rep', 'tel'].map((k) => `${IOT}:topicfilter/kk/v1/${k}/*`),
      ],
      'iot:Receive': [
        ...['flow', 'fog', 'haz'].map((k) => `${IOT}:topic/kk/v1/${k}/*`),
        `${IOT}:topic/kk/v1/ops/incidents`,
        ...['rep', 'tel'].map((k) => `${IOT}:topic/kk/v1/${k}/*`),
      ],
    });
    expect(JSON.stringify(t.realtime.toJSON())).not.toContain('RetainPublish');

    const trust = props.AssumeRolePolicyDocument.Statement[0];
    expect(trust?.Action).toBe('sts:AssumeRoleWithWebIdentity');
    expect(trust?.Condition).toEqual({
      StringEquals: { 'cognito-identity.amazonaws.com:aud': { Ref: 'GuestIdentityPool' } },
      'ForAnyValue:StringLike': { 'cognito-identity.amazonaws.com:amr': 'unauthenticated' },
    });
  });

  it('looks up the ATS data endpoint with a single least-privilege SDK call', () => {
    const cr = only(resourcesOf(t.realtime, 'Custom::IotDataEndpoint'));
    const create = JSON.stringify((cr.Properties as { Create: unknown }).Create);
    expect(create).toContain('describeEndpoint');
    expect(create).toContain('iot:Data-ATS');
    t.realtime.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: [{ Action: 'iot:DescribeEndpoint', Effect: 'Allow', Resource: '*' }],
      },
    });
  });

  it('outputs what the web config needs', () => {
    for (const key of ['IdentityPoolId', 'Region', 'IotEndpoint']) t.realtime.hasOutput(key, {});
  });
});

describe('KkMaps', () => {
  it('creates a referrer-restricted API key for maps, place search and car routes', () => {
    t.maps.hasResourceProperties('AWS::Location::APIKey', {
      KeyName: 'kohra-kavach-maps',
      NoExpiry: true,
      ForceDelete: true,
      Restrictions: {
        AllowActions: [
          'geo-maps:GetTile',
          'geo-maps:GetStaticMap',
          'geo-places:Autocomplete',
          'geo-places:Suggest',
          'geo-places:GetPlace',
          'geo-places:Geocode',
          'geo-routes:CalculateRoutes',
        ],
        AllowResources: [
          'arn:aws:geo-maps:ap-south-1::provider/default',
          'arn:aws:geo-places:ap-south-1::provider/default',
          'arn:aws:geo-routes:ap-south-1::provider/default',
        ],
        AllowReferers: ['https://*.amplifyapp.com/*', 'http://localhost:*/*'],
      },
    });
    t.maps.hasOutput('MapsApiKeyName', {});
  });
});

describe('KkWeb', () => {
  it('creates a Git-less Amplify app with the SPA rewrite and security headers', () => {
    const app = only(resourcesOf(t.web, 'AWS::Amplify::App')).Properties as Record<string, unknown>;
    expect(app.Platform).toBe('WEB');
    expect(app.Repository).toBeUndefined();
    expect(app.CustomRules).toEqual([
      expect.objectContaining({ Target: '/index.html', Status: '200' }),
    ]);
    const headers = String(app.CustomHeaders);
    for (const h of [
      'Strict-Transport-Security',
      'X-Content-Type-Options',
      'Referrer-Policy',
      'Permissions-Policy',
    ]) {
      expect(headers).toContain(h);
    }
    expect(headers).toContain('strict-origin-when-cross-origin');
    expect(headers).toContain('screen-wake-lock=(self)');
    t.web.hasResourceProperties('AWS::Amplify::Branch', {
      BranchName: 'main',
      Stage: 'PRODUCTION',
      EnableAutoBuild: false,
    });
    for (const key of ['AppId', 'DefaultDomain', 'BranchUrl']) t.web.hasOutput(key, {});
  });
});

describe('KkApi', () => {
  it('runs every handler on nodejs22.x arm64 ESM, 256 MB, 5 s, X-Ray, no reserved concurrency', () => {
    const fns = resourcesOf(t.api, 'AWS::Lambda::Function');
    expect(Object.keys(fns)).toHaveLength(4);
    for (const fn of Object.values(fns)) {
      expect(fn.Properties).toMatchObject({
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Handler: 'index.handler',
        MemorySize: 256,
        Timeout: 5,
        TracingConfig: { Mode: 'Active' },
      });
      expect(fn.Properties?.ReservedConcurrentExecutions).toBeUndefined();
      expect(fn.Properties?.LoggingConfig).toBeDefined();
    }
    t.api.allResourcesProperties('AWS::Logs::LogGroup', { RetentionInDays: 14 });
  });

  it('exposes the /v1 routes on a throttled, access-logged $default stage', () => {
    const routes = Object.values(resourcesOf(t.api, 'AWS::ApiGatewayV2::Route'))
      .map((r) => r.Properties?.RouteKey)
      .sort();
    expect(routes).toEqual([
      'GET /v1/corridors',
      'GET /v1/incidents',
      'GET /v1/runs/{runId}',
      'GET /v1/runs/{runId}/result',
      'GET /v1/state',
      'GET /v1/time',
      'POST /v1/incidents/{id}/ack',
      'POST /v1/montecarlo',
      'POST /v1/recordings/{recordingId}/chunks',
      'POST /v1/runs/{runId}/stop',
      'POST /v1/scenarios',
    ]);
    t.api.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AutoDeploy: true,
      DefaultRouteSettings: { ThrottlingRateLimit: 50, ThrottlingBurstLimit: 100 },
      AccessLogSettings: {
        DestinationArn: Match.anyValue(),
        Format: Match.stringLikeRegexp('requestId'),
      },
    });
  });

  it('allows CORS only from the Amplify branch and local dev servers', () => {
    const api = only(resourcesOf(t.api, 'AWS::ApiGatewayV2::Api')).Properties as {
      CorsConfiguration: { AllowOrigins: unknown[]; AllowMethods: string[] };
    };
    const origins = api.CorsConfiguration.AllowOrigins;
    expect(origins.slice(1)).toEqual(['http://localhost:5173', 'http://localhost:4173']);
    expect(JSON.stringify(origins[0])).toContain('https://main.');
    expect(JSON.stringify(origins[0])).toContain('KkWeb');
    expect(api.CorsConfiguration.AllowMethods).toEqual(['GET', 'POST']);
  });

  function roleStatements(
    rolePrefix: string,
  ): { Action: string | string[]; Resource: unknown; Sid?: string }[] {
    const policies = Object.entries(resourcesOf(t.api, 'AWS::IAM::Policy')).filter(([id]) =>
      id.startsWith(rolePrefix),
    );
    expect(policies).toHaveLength(1);
    return (policies[0]?.[1].Properties as { PolicyDocument: { Statement: never[] } })
      .PolicyDocument.Statement;
  }

  it('gives each function only its own log group, X-Ray and its explicit data actions', () => {
    const baseActions = [
      ['logs:CreateLogStream', 'logs:PutLogEvents'],
      ['xray:PutTelemetryRecords', 'xray:PutTraceSegments'],
    ];
    for (const name of ['TimeRole', 'CorridorsRole']) {
      expect(roleStatements(name).map((s) => s.Action)).toEqual(baseActions);
    }
    const state = roleStatements('StateRole');
    expect(state.map((s) => s.Action)).toEqual([...baseActions, 'dynamodb:Query']);
    expect(JSON.stringify(state[2]?.Resource)).toMatch(/Hazards.*|Flow.*|Fog.*/);
    expect((state[2]?.Resource as unknown[]).length).toBe(3);

    const rec = roleStatements('RecordingChunksRole');
    expect(rec.map((s) => s.Action)).toEqual([...baseActions, 's3:PutObject']);
    expect(JSON.stringify(rec[2]?.Resource)).toContain('/recordings/*');
    expect(JSON.stringify(rec[2]?.Resource)).toContain('Recordings');

    const managed = Object.values(resourcesOf(t.api, 'AWS::IAM::Role')).filter(
      (r) => r.Properties?.ManagedPolicyArns,
    );
    expect(managed).toEqual([]);
  });

  it('outputs the API base URL', () => {
    t.api.hasOutput('ApiBaseUrl', {});
  });
});
