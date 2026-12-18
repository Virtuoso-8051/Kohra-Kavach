import { useState } from 'react';
import { LinkArrow } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { cn } from '../../lib/cn';

interface Service {
  id: string;
  name: string;
  job: string;
}
interface Layer {
  title: string;
  services: readonly Service[];
}

/** Plan section 4: every service has a real job. */
const LAYERS: readonly Layer[] = [
  {
    title: 'Real time',
    services: [
      {
        id: 'iot',
        name: 'AWS IoT Core',
        job: 'MQTT over WebSockets for all real-time traffic. Retained messages hold the current hazard, fog and flow state, and rules route data onward. The phone-to-phone fast path runs here with no function in the middle.',
      },
      {
        id: 'cognito',
        name: 'Amazon Cognito',
        job: 'Anonymous guest credentials for drivers, scoped to their own topics; operator sign-in for Control Room actions.',
      },
      {
        id: 'apigw',
        name: 'Amazon API Gateway',
        job: 'HTTP API for time sync, incidents, acknowledgements, manual hazards and scenario control.',
      },
    ],
  },
  {
    title: 'Compute and flow',
    services: [
      {
        id: 'lambda',
        name: 'AWS Lambda',
        job: 'Fusion of hazard reports, flow analysis, fog ingest, API handlers, the Ghost Fleet runner and Monte Carlo batches.',
      },
      {
        id: 'sfn',
        name: 'AWS Step Functions',
        job: 'Incident workflow with acknowledgement and escalation, scenario runs, and the distributed Monte Carlo of thousands of simulated crashes.',
      },
      {
        id: 'eb',
        name: 'Amazon EventBridge',
        job: 'Event bus for incident events, and a scheduler that pulls fog observations.',
      },
      { id: 'sns', name: 'Amazon SNS', job: 'Email alerts to operators and escalation contacts.' },
    ],
  },
  {
    title: 'Data',
    services: [
      {
        id: 'ddb',
        name: 'Amazon DynamoDB',
        job: 'Hazards, reports, incidents, fog and flow state, with conditional writes and TTL.',
      },
      {
        id: 'kinesis',
        name: 'Kinesis Data Streams',
        job: 'Buffers telemetry and reports for batch flow analysis and the data lake (provisioned shards).',
      },
      {
        id: 'firehose',
        name: 'Amazon Data Firehose',
        job: 'Streams records into Parquet files in S3.',
      },
      {
        id: 's3',
        name: 'Amazon S3',
        job: 'The data lake, voice clips, corridor geometry, simulation results and flight recordings.',
      },
      {
        id: 'athena',
        name: 'AWS Glue and Athena',
        job: 'SQL over the lake for after-action reports, latency statistics and replays.',
      },
    ],
  },
  {
    title: 'Experience',
    services: [
      {
        id: 'location',
        name: 'Amazon Location Service',
        job: 'Map styles and satellite imagery for the Control Room and Replay, through MapLibre.',
      },
      {
        id: 'polly',
        name: 'Amazon Polly',
        job: 'Hindi and English voice clips, generated once at build time and cached offline in the app.',
      },
      { id: 'amplify', name: 'AWS Amplify Hosting', job: 'HTTPS hosting of this web app.' },
    ],
  },
  {
    title: 'Operate',
    services: [
      {
        id: 'cw',
        name: 'Amazon CloudWatch',
        job: 'End-to-end latency metric, dashboards and alarms.',
      },
      { id: 'xray', name: 'AWS X-Ray', job: 'Traces across API, functions and tables.' },
      {
        id: 'cdk',
        name: 'AWS CDK',
        job: 'All infrastructure as code: one command to deploy, one to destroy.',
      },
      {
        id: 'iam',
        name: 'AWS IAM',
        job: 'Least-privilege roles per function and topic-scoped IoT permissions.',
      },
      {
        id: 'budgets',
        name: 'AWS Budgets',
        job: 'Spend alert, so the project can never surprise its owner.',
      },
    ],
  },
];

export function AwsStack() {
  const [activeId, setActiveId] = useState('iot');
  const all = LAYERS.flatMap((l) => l.services);
  const active = all.find((s) => s.id === activeId) ?? all[0]!;
  return (
    <Section id="aws" index={5} label="Built on AWS" tone="haze" labelledBy="aws-title">
      <Reveal>
        <SectionTitle id="aws-title">
          Twenty services. <span className="text-ink-400">Every one has a real job.</span>
        </SectionTitle>
      </Reveal>
      <Reveal className="mt-12">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          <div
            className="grid gap-x-6 gap-y-6 sm:grid-cols-2"
            role="list"
            aria-label="AWS services"
          >
            {LAYERS.map((layer) => (
              <div
                key={layer.title}
                role="listitem"
                className="rounded-[6px] border border-mist-200 bg-white/85 p-4 backdrop-blur"
              >
                <p className="label-caps mb-3 text-ink-400">{layer.title}</p>
                <ul className="flex flex-wrap gap-2">
                  {layer.services.map((s) => (
                    <li key={s.id}>
                      <button
                        type="button"
                        aria-pressed={s.id === active.id}
                        data-testid={`aws-${s.id}`}
                        onMouseEnter={() => setActiveId(s.id)}
                        onFocus={() => setActiveId(s.id)}
                        onClick={() => setActiveId(s.id)}
                        className={cn(
                          'min-h-10 rounded-[2px] border px-3 text-[14px] font-medium transition-colors',
                          s.id === active.id
                            ? 'border-ink-900 bg-ink-900 text-white'
                            : 'border-mist-300 bg-white text-ink-900 hover:border-ink-900',
                        )}
                      >
                        {s.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div
            className="min-h-[220px] self-start rounded-[6px] bg-gradient-to-br from-brand-900 to-brand-700 p-6 text-white shadow-[var(--shadow-lift)] sm:p-8"
            aria-live="polite"
            data-testid="aws-detail"
          >
            <p className="label-caps text-white/60">What it does here</p>
            <p className="mt-3 text-[28px] font-light leading-tight tracking-tight">
              {active.name}
            </p>
            <p className="mt-4 text-[16px] leading-relaxed text-white/85">{active.job}</p>
          </div>
        </div>
      </Reveal>
      <Reveal className="mt-10 flex flex-wrap items-center gap-6">
        <p className="text-[15px] text-ink-600">
          Fast path:{' '}
          <span className="font-medium text-ink-900">phone → IoT Core → phones behind</span>. Fully
          serverless, so nothing idles.
        </p>
        <LinkArrow to="/diag">Test the live connection</LinkArrow>
      </Reveal>
    </Section>
  );
}
