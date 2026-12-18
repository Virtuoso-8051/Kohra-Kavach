/**
 * KkWeb: classic Amplify Hosting app for the PWA (HTTPS without a CloudFront distribution in our
 * account, plan §4 #15). No Git repository: builds are uploaded as zips by tools/deploy-web.
 */
import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnApp, CfnBranch } from 'aws-cdk-lib/aws-amplify';
import type { Construct } from 'constructs';
import { WEB_BRANCH } from '../config.js';
import { customHeadersYaml, spaRewriteRule } from '../web-hosting.js';

export class WebStack extends Stack {
  readonly appId: string;
  /** https://main.<appId>.amplifyapp.com: the browser origin of the web app. */
  readonly branchUrl: string;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const app = new CfnApp(this, 'App', {
      name: 'kohra-kavach',
      description: 'Kohra Kavach PWA: Drive mode, Control Room, Fog Lab (manual zip deploys)',
      platform: 'WEB',
      customRules: [spaRewriteRule()],
      customHeaders: customHeadersYaml(),
    });

    const branch = new CfnBranch(this, 'Branch', {
      appId: app.attrAppId,
      branchName: WEB_BRANCH,
      stage: 'PRODUCTION',
      enableAutoBuild: false,
      description: 'Production branch, deployed with tools/deploy-web',
    });

    this.appId = app.attrAppId;
    this.branchUrl = `https://${branch.branchName}.${app.attrDefaultDomain}`;

    new CfnOutput(this, 'AppId', { value: app.attrAppId });
    new CfnOutput(this, 'DefaultDomain', { value: app.attrDefaultDomain });
    new CfnOutput(this, 'BranchName', { value: branch.branchName });
    new CfnOutput(this, 'BranchUrl', { value: this.branchUrl });
  }
}
