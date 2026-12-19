/**
 * Shared helpers for the deployment tools: admin credentials (AWS_PROFILE, default "andaaz"),
 * the fixed region, and CloudFormation stack outputs. Stack ids and output keys must match
 * infra/lib/config.ts and the CfnOutput ids in infra/lib/stacks/*.
 */
import { fileURLToPath } from 'node:url';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { fromIni } from '@aws-sdk/credential-providers';

/** Always explicit: the andaaz profile's default region is us-east-1. */
export const REGION = process.env.KK_REGION ?? 'ap-south-1';
export const PROFILE = process.env.AWS_PROFILE ?? 'andaaz';
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const STACKS = { data: 'KkData', realtime: 'KkRealtime', maps: 'KkMaps', web: 'KkWeb', api: 'KkApi', pipeline: 'KkPipeline', incidents: 'KkIncidents' } as const;

export function adminCredentials() {
  return fromIni({ profile: PROFILE });
}

export type Outputs = Record<string, string>;

export async function stackOutputs(stackName: string): Promise<Outputs> {
  const cfn = new CloudFormationClient({ region: REGION, credentials: adminCredentials() });
  const res = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
  const stack = res.Stacks?.[0];
  if (!stack) throw new Error(`stack ${stackName} not found in ${REGION} (deploy it first)`);
  const out: Outputs = {};
  for (const o of stack.Outputs ?? []) if (o.OutputKey && o.OutputValue) out[o.OutputKey] = o.OutputValue;
  return out;
}

export function requireOutput(outputs: Outputs, stack: string, key: string): string {
  const v = outputs[key];
  if (!v) throw new Error(`output ${key} missing on stack ${stack}`);
  return v;
}

/**
 * Amazon Location Maps v2 style descriptor URL (GET /v2/styles/{Style}/descriptor). Standard takes
 * color-scheme (Light|Dark); political-view=IND follows India's official boundaries.
 */
export function mapStyleUrl(region: string, style: 'Standard' | 'Monochrome' | 'Hybrid' | 'Satellite', key: string, colorScheme?: 'Light' | 'Dark'): string {
  const q = [`key=${encodeURIComponent(key)}`];
  if (colorScheme) q.push(`color-scheme=${colorScheme}`);
  q.push('political-view=IND');
  return `https://maps.geo.${region}.amazonaws.com/v2/styles/${style}/descriptor?${q.join('&')}`;
}
