/**
 * The Kohra Kavach CDK app: five stacks in ap-south-1, every resource tagged project=kohra-kavach,
 * and cdk-nag AwsSolutions checks on everything (findings are fixed or suppressed with a reason).
 *
 * Dependencies (deploy order): KkWeb -> KkData -> KkApi; KkData + KkRealtime -> KkPipeline; KkMaps is independent.
 */
import { Tags, Validations, type App, type StackProps } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { PROJECT_TAG, STACK_IDS, assertTargetAccount, readConfig } from './config.js';
import { ApiStack } from './stacks/api-stack.js';
import { DataStack } from './stacks/data-stack.js';
import { MapsStack } from './stacks/maps-stack.js';
import { PipelineStack } from './stacks/pipeline-stack.js';
import { RealtimeStack } from './stacks/realtime-stack.js';
import { WebStack } from './stacks/web-stack.js';

export interface KkStacks {
  data: DataStack;
  realtime: RealtimeStack;
  maps: MapsStack;
  web: WebStack;
  api: ApiStack;
  pipeline: PipelineStack;
}

export function buildKohraKavach(app: App): KkStacks {
  const cfg = readConfig(app);
  assertTargetAccount(cfg);

  const base: StackProps = {
    env: { account: cfg.account, region: cfg.region },
    tags: { [PROJECT_TAG.key]: PROJECT_TAG.value },
    terminationProtection: false,
  };

  const web = new WebStack(app, STACK_IDS.web, {
    ...base,
    description: 'Kohra Kavach: Amplify Hosting for the PWA',
  });
  const data = new DataStack(app, STACK_IDS.data, {
    ...base,
    description: 'Kohra Kavach: DynamoDB state tables, assets and flight-recorder buckets',
    webOrigin: web.branchUrl,
    devOrigins: cfg.devOrigins,
  });
  const realtime = new RealtimeStack(app, STACK_IDS.realtime, {
    ...base,
    description: 'Kohra Kavach: anonymous driver identities and IoT Core access',
  });
  const maps = new MapsStack(app, STACK_IDS.maps, {
    ...base,
    description: 'Kohra Kavach: Amazon Location API key for maps',
    referers: cfg.mapReferers,
  });
  const api = new ApiStack(app, STACK_IDS.api, {
    ...base,
    description: 'Kohra Kavach: HTTP API (/v1) and handlers',
    data,
    webOrigin: web.branchUrl,
    devOrigins: cfg.devOrigins,
  });

  const pipeline = new PipelineStack(app, STACK_IDS.pipeline, {
    ...base,
    description: 'Kohra Kavach: real-time pipeline (fusion, flow, fog, Kinesis, lake, IoT rules)',
    data,
    realtime,
  });

  Tags.of(app).add(PROJECT_TAG.key, PROJECT_TAG.value);
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));

  return { data, realtime, maps, web, api, pipeline };
}
