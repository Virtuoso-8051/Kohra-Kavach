#!/usr/bin/env node
/**
 * CDK entry point:  cd infra && AWS_PROFILE=andaaz npx cdk synth | diff | deploy
 * Account, region and allowed origins come from cdk.json context (kk:*).
 */
import { App } from 'aws-cdk-lib';
import { buildKohraKavach } from '../lib/app.js';

const app = new App();
buildKohraKavach(app);
app.synth();
