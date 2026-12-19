/**
 * The Kohra Kavach CDK app: eight stacks in ap-south-1, every resource tagged project=kohra-kavach,
 * and cdk-nag AwsSolutions checks on everything (findings are fixed or suppressed with a reason).
 *
 * Dependencies (deploy order): KkWeb -> KkData; KkData + KkRealtime -> KkWorkflows -> KkPipeline
 * (the pipeline trusts the Ghost Fleet role from KkWorkflows) -> KkIncidents (rule on the pipeline's
 * event bus) -> KkApi (routes for workflows and incidents); KkMaps is independent.
 */
import { existsSync, readFileSync } from 'node:fs';
import { Tags, Validations, type App, type StackProps } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { PROJECT_TAG, REPO_ROOT, STACK_IDS, assertTargetAccount, readConfig } from './config.js';
import { ApiStack } from './stacks/api-stack.js';
import { DataStack } from './stacks/data-stack.js';
import { IncidentsStack } from './stacks/incidents-stack.js';
import { MapsStack } from './stacks/maps-stack.js';
import { PipelineStack } from './stacks/pipeline-stack.js';
import { RealtimeStack } from './stacks/realtime-stack.js';
import { WebStack } from './stacks/web-stack.js';
import { WorkflowsStack } from './stacks/workflows-stack.js';

/**
 * Alert recipients that must not live in the public repo: a git-ignored `infra/private/alert-emails.json`
 * (an array of addresses). Used only when `kk:alertEmails` in cdk.json is empty.
 */
function privateAlertEmails(): string[] {
  const file = `${REPO_ROOT}infra/private/alert-emails.json`;
  if (!existsSync(file)) return [];
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const ok = /^[^\s@]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}$/i;
  return Array.isArray(parsed) ? parsed.filter((e): e is string => typeof e === 'string' && ok.test(e)) : [];
}

export interface KkStacks {
  data: DataStack;
  realtime: RealtimeStack;
  maps: MapsStack;
  web: WebStack;
  api: ApiStack;
  pipeline: PipelineStack;
  workflows: WorkflowsStack;
  incidents: IncidentsStack;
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
  const workflows = new WorkflowsStack(app, STACK_IDS.workflows, {
    ...base,
    description: 'Kohra Kavach: Monte Carlo and Ghost Fleet workflows (Step Functions)',
    data,
    realtime,
    lambdaConcurrencyQuota: cfg.lambdaConcurrencyQuota,
    ...(cfg.demoKeySha256 ? { demoKeySha256: cfg.demoKeySha256 } : {}),
  });
  const pipeline = new PipelineStack(app, STACK_IDS.pipeline, {
    ...base,
    description: 'Kohra Kavach: real-time pipeline (fusion, flow, fog, Kinesis, lake, IoT rules)',
    data,
    realtime,
    ghostFleetRoleId: workflows.fleet.role.roleId,
  });

  const incidents = new IncidentsStack(app, STACK_IDS.incidents, {
    ...base,
    description: 'Kohra Kavach: operator sign-in (Cognito), incident workflow (Step Functions) and SNS email alerts',
    data,
    realtime,
    webOrigin: web.branchUrl,
    alertEmails: cfg.alertEmails.length > 0 ? cfg.alertEmails : privateAlertEmails(),
  });
  // The rule targets the pipeline's event bus by name: deploy the bus first.
  incidents.addStackDependency(pipeline);

  const api = new ApiStack(app, STACK_IDS.api, {
    ...base,
    description: 'Kohra Kavach: HTTP API (/v1) and handlers',
    data,
    workflows,
    incidents,
    webOrigin: web.branchUrl,
    devOrigins: cfg.devOrigins,
  });

  Tags.of(app).add(PROJECT_TAG.key, PROJECT_TAG.value);
  Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));

  return { data, realtime, maps, web, api, pipeline, workflows, incidents };
}
