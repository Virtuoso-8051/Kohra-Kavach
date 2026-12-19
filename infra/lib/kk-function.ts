/**
 * Standard Kohra Kavach Lambda: Node.js 22 on arm64, ESM bundle built by the local esbuild (no
 * Docker), minified with source maps, X-Ray active tracing, Powertools logging, its own log group
 * (2 weeks) and its own role that can write only to that log group. Callers add data permissions
 * explicitly with addToRolePolicy, so every function stays least-privilege.
 * No reserved concurrency: new accounts start with a total of 10 (plan §17).
 */
import * as path from 'node:path';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import { Role, ServicePrincipal, type PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime, Tracing } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { REPO_ROOT } from './config.js';
import { NAG_REASONS, acknowledge } from './nag.js';

/**
 * Bundled CommonJS dependencies (aws-xray-sdk-core under the Powertools Tracer) call require();
 * ESM output needs a real require, as recommended by the Powertools docs for ESM bundles.
 */
const ESM_REQUIRE_BANNER = "import { createRequire } from 'module';const require = createRequire(import.meta.url);";

/** Committed corridor geometry, copied into every bundle as corridors/ (services/src/lib/corridors.ts). */
export const CORRIDORS_SOURCE_DIR = path.join(REPO_ROOT, 'data', 'corridors');
export const BUNDLED_CORRIDORS_DIR = 'corridors';
/** Nodal zones (manifest + one streets file per zone, ~140 kB), copied as zones/ and read lazily. */
export const ZONES_SOURCE_DIR = path.join(REPO_ROOT, 'data', 'zones');
export const BUNDLED_ZONES_DIR = 'zones';

/**
 * Shell command (cmd on Windows, bash elsewhere) that copies data/corridors/*.json into the bundle
 * output with Node itself, so it works the same on every OS and needs no Docker.
 */
export function copyCorridorsCommand(outputDir: string): string {
  const script =
    "const f=require('fs'),p=require('path');const[s,d]=process.argv.slice(1);f.mkdirSync(d,{recursive:true});" +
    "for(const n of f.readdirSync(s))if(n.endsWith('.json'))f.copyFileSync(p.join(s,n),p.join(d,n))";
  return `node -e "${script}" "${CORRIDORS_SOURCE_DIR}" "${path.join(outputDir, BUNDLED_CORRIDORS_DIR)}"`;
}

/** Same for data/zones (one <zone>.json per nodal zone, every street included); a missing directory copies nothing. */
export function copyZonesCommand(outputDir: string): string {
  const script =
    "const f=require('fs'),p=require('path');const[s,d]=process.argv.slice(1);if(f.existsSync(s)){f.mkdirSync(d,{recursive:true});" +
    "for(const n of f.readdirSync(s))if(n.endsWith('.json')||n.endsWith('.geojson'))f.copyFileSync(p.join(s,n),p.join(d,n))}";
  return `node -e "${script}" "${ZONES_SOURCE_DIR}" "${path.join(outputDir, BUNDLED_ZONES_DIR)}"`;
}

export interface KkFunctionProps {
  /** Handler file relative to the repository root, e.g. services/src/api/time.ts (export `handler`). */
  entry: string;
  /** POWERTOOLS_SERVICE_NAME, e.g. kk-api-time. */
  serviceName: string;
  description: string;
  environment?: Record<string, string>;
  memorySize?: number;
  timeout?: Duration;
}

export class KkFunction extends Construct {
  readonly fn: NodejsFunction;
  readonly role: Role;
  readonly logGroup: LogGroup;

  constructor(scope: Construct, id: string, props: KkFunctionProps) {
    super(scope, id);

    this.logGroup = new LogGroup(this, 'Logs', {
      retention: RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.role = new Role(this, 'Role', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: `Execution role of ${props.serviceName}: own log group, X-Ray, and explicitly granted data actions only`,
    });
    this.logGroup.grantWrite(this.role);

    this.fn = new NodejsFunction(this, 'Fn', {
      entry: path.join(REPO_ROOT, props.entry),
      handler: 'handler',
      description: props.description,
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: props.memorySize ?? 256,
      timeout: props.timeout ?? Duration.seconds(5),
      tracing: Tracing.ACTIVE,
      role: this.role,
      logGroup: this.logGroup,
      projectRoot: REPO_ROOT,
      depsLockFilePath: path.join(REPO_ROOT, 'package-lock.json'),
      environment: {
        POWERTOOLS_SERVICE_NAME: props.serviceName,
        POWERTOOLS_LOG_LEVEL: 'INFO',
        NODE_OPTIONS: '--enable-source-maps',
        ...props.environment,
      },
      bundling: {
        format: OutputFormat.ESM,
        target: 'node22',
        mainFields: ['module', 'main'],
        minify: true,
        sourceMap: true,
        sourcesContent: false,
        // Bundle everything (AWS SDK included): the deployed code is exactly what the tests ran.
        externalModules: [],
        banner: ESM_REQUIRE_BANNER,
        forceDockerBundling: false,
        // Every function gets the corridor catalogue as plain files (a few tens of kB), read at cold start,
        // and the nodal zones (street geometry read only when a zone street is first asked for).
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (_inputDir: string, outputDir: string) => [copyCorridorsCommand(outputDir), copyZonesCommand(outputDir)],
        },
      },
    });

    acknowledge(
      this,
      { id: 'AwsSolutions-L1', reason: NAG_REASONS.nodeRuntime },
      { id: 'AwsSolutions-IAM5[Resource::*]', reason: NAG_REASONS.xray },
    );
  }

  addToRolePolicy(statement: PolicyStatement): void {
    this.role.addToPrincipalPolicy(statement);
  }
}
