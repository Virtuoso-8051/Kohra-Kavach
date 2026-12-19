import { useState } from 'react';
import { LinkArrow, tiltHandlers } from '../../components/Button';
import { Reveal } from '../../components/Reveal';
import { Section, SectionTitle } from '../../components/Section';
import { cn } from '../../lib/cn';
import { usePrefersReducedMotion } from '../../lib/hooks';

interface Service {
  id: string;
  name: string;
  job: string;
}
interface Layer {
  title: string;
  services: readonly Service[];
}

/** Every service listed here is deployed and has a real job (keep in step with infra/). */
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
        job: 'Anonymous guest credentials for drivers, scoped to their own topics (identity pool), and operator sign-in for the Control Room (user pool with an operators group).',
      },
      {
        id: 'apigw',
        name: 'Amazon API Gateway',
        job: 'HTTP API for time sync, live state, corridors, the incident list, operator acknowledgements (Cognito JWT authorizer), flight-recorder uploads and simulation runs.',
      },
    ],
  },
  {
    title: 'Compute and flow',
    services: [
      {
        id: 'lambda',
        name: 'AWS Lambda',
        job: 'Fusion of hazard reports, flow analysis, fog ingest, API handlers, incident workflow tasks, the Ghost Fleet runner and Monte Carlo batches.',
      },
      {
        id: 'sfn',
        name: 'AWS Step Functions',
        job: 'Incident workflow: email alert, wait for an operator to acknowledge, escalate after two minutes, monitor until the road clears, then write an after-action report. Also Ghost Fleet scenario runs and the distributed Monte Carlo of thousands of simulated crashes.',
      },
      {
        id: 'eb',
        name: 'Amazon EventBridge',
        job: 'Event bus that starts the incident workflow when a hazard is confirmed, and a scheduler for the fog ingest and the fusion tick.',
      },
      {
        id: 'sns',
        name: 'Amazon SNS',
        job: 'Email alerts to operators for every new incident, and again when nobody acknowledges it in time.',
      },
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
        job: 'Delivers the stream to S3 as compressed JSON lines, partitioned by date and hour.',
      },
      {
        id: 's3',
        name: 'Amazon S3',
        job: 'The data lake, simulation results, after-action incident reports and flight recordings.',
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
        job: 'End-to-end alert latency metrics (fast and confirm path), structured logs for every function, and workflow execution logs.',
      },
      {
        id: 'xray',
        name: 'AWS X-Ray',
        job: 'Traces across functions, workflows and tables.',
      },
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

interface DiagramNode {
  id: string;
  title: string;
  sub: string;
  x: number;
  y: number;
  accent: string;
}
const NODE_W = 170;
const NODE_H = 62;
const NODES: readonly DiagramNode[] = [
  { id: 'phones', title: 'Phones', sub: 'Drive mode', x: 20, y: 190, accent: '#0e76ff' },
  {
    id: 'location',
    title: 'Location · Polly',
    sub: 'maps and voice',
    x: 20,
    y: 330,
    accent: '#7c6cf0',
  },
  { id: 'cognito', title: 'Cognito', sub: 'guests, operators', x: 260, y: 50, accent: '#14b8a6' },
  { id: 'iot', title: 'IoT Core', sub: 'MQTT broker', x: 260, y: 190, accent: '#0e76ff' },
  { id: 'apigw', title: 'API Gateway', sub: 'time, state, ops', x: 260, y: 330, accent: '#14b8a6' },
  { id: 'ddb', title: 'DynamoDB', sub: 'hazard state', x: 500, y: 50, accent: '#7c6cf0' },
  { id: 'lambda', title: 'Lambda', sub: 'fusion engine', x: 500, y: 190, accent: '#f08c00' },
  {
    id: 'sfn',
    title: 'Step Functions',
    sub: 'incidents, Monte Carlo',
    x: 500,
    y: 330,
    accent: '#f08c00',
  },
  { id: 's3', title: 'Kinesis · S3', sub: 'lake, reports', x: 740, y: 50, accent: '#7c6cf0' },
  { id: 'cw', title: 'CloudWatch', sub: 'latency, traces', x: 740, y: 190, accent: '#14b8a6' },
  {
    id: 'sns',
    title: 'SNS · EventBridge',
    sub: 'operator alerts',
    x: 740,
    y: 330,
    accent: '#f08c00',
  },
];
const PHONES_JOB =
  'The driver app, installed from the browser. It detects stops, publishes hazard reports straight to IoT Core, subscribes to the road ahead and speaks the warning. Safe speed is computed on the phone, so it works with no network.';

interface Edge {
  id: string;
  d: string;
  color: string;
  dur: number;
  begin: number;
  label?: string;
}
const EDGES: readonly Edge[] = [
  { id: 'fast', d: 'M190 208 L260 208', color: '#0e76ff', dur: 1.2, begin: 0 },
  { id: 'wave', d: 'M260 232 L190 232', color: '#14b8a6', dur: 1.2, begin: 0.6 },
  { id: 'auth', d: 'M260 81 C170 81 105 120 105 190', color: '#14b8a6', dur: 2.6, begin: 0.3 },
  { id: 'voice', d: 'M105 330 L105 252', color: '#7c6cf0', dur: 1.8, begin: 0.9 },
  { id: 'rule', d: 'M430 221 L500 221', color: '#0e76ff', dur: 1.1, begin: 0.2 },
  { id: 'state', d: 'M585 190 L585 112', color: '#7c6cf0', dur: 1.5, begin: 0.7 },
  { id: 'lake', d: 'M670 200 C710 150 720 100 740 88', color: '#7c6cf0', dur: 2.2, begin: 0.4 },
  { id: 'metrics', d: 'M670 221 L740 221', color: '#14b8a6', dur: 1.3, begin: 1 },
  { id: 'flow', d: 'M585 252 L585 330', color: '#f08c00', dur: 1.6, begin: 0.5 },
  { id: 'notify', d: 'M670 361 L740 361', color: '#f08c00', dur: 1.3, begin: 1.1 },
  { id: 'api', d: 'M430 361 C470 361 490 280 520 252', color: '#14b8a6', dur: 2, begin: 0.8 },
];

const COUNT_WORDS: Record<number, string> = {
  18: 'Eighteen',
  19: 'Nineteen',
  20: 'Twenty',
  21: 'Twenty-one',
  22: 'Twenty-two',
};
const SERVICE_COUNT = LAYERS.reduce((n, l) => n + l.services.length, 0);
const COUNT_TEXT = COUNT_WORDS[SERVICE_COUNT] ?? String(SERVICE_COUNT);

export function AwsStack() {
  const [activeId, setActiveId] = useState('iot');
  const reduce = usePrefersReducedMotion();
  const all = LAYERS.flatMap((l) => l.services);
  const job = (id: string): { name: string; job: string } => {
    if (id === 'phones') return { name: 'Phones', job: PHONES_JOB };
    const key = id === 's3' ? 's3' : id;
    const svc = all.find((x) => x.id === key) ?? all[0]!;
    const extra =
      id === 's3'
        ? ' Telemetry flows through Kinesis and Firehose into S3 as compressed JSON lines.'
        : id === 'location'
          ? ' Polly clips are generated once; the app caches them offline.'
          : '';
    return {
      name: id === 'location' ? 'Amazon Location and Polly' : svc.name,
      job: svc.job + extra,
    };
  };
  const active = job(activeId);
  const activeNode = NODES.find((n) => n.id === activeId);
  return (
    <Section id="aws" index={3} label="Built on AWS" tint="lav" labelledBy="aws-title">
      <Reveal>
        <SectionTitle id="aws-title">
          {COUNT_TEXT} services. <span className="text-ink-400">Every one has a real job.</span>
        </SectionTitle>
      </Reveal>
      <Reveal className="mt-12">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)]">
          <div className="glass glass-glow rounded-[22px] p-3 sm:p-5" style={{ perspective: 1400 }}>
            <div
              className="relative"
              style={{
                transform:
                  'perspective(1400px) rotateX(calc(var(--rx, 0deg) * 0.5)) rotateY(calc(var(--ry, 0deg) * 0.5))',
                transition: 'transform 220ms var(--ease-out-soft)',
              }}
              {...(reduce ? {} : tiltHandlers)}
            >
              <svg
                viewBox="0 0 930 430"
                className="block w-full"
                role="group"
                aria-label="Architecture: phones publish to IoT Core, which fans warnings out to phones and feeds Lambda, DynamoDB, the data lake and operator alerts"
              >
                <defs>
                  <linearGradient id="aws-node" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#ffffff" stopOpacity="0.95" />
                    <stop offset="1" stopColor="#e6eefb" stopOpacity="0.9" />
                  </linearGradient>
                  <filter id="aws-shadow" x="-20%" y="-20%" width="140%" height="160%">
                    <feDropShadow
                      dx="0"
                      dy="6"
                      stdDeviation="6"
                      floodColor="#284a86"
                      floodOpacity="0.22"
                    />
                  </filter>
                </defs>
                {EDGES.map((e) => (
                  <g key={e.id}>
                    <path
                      d={e.d}
                      fill="none"
                      stroke={e.color}
                      strokeOpacity="0.35"
                      strokeWidth="2"
                      strokeDasharray="6 6"
                      className={reduce ? undefined : 'animate-flow'}
                    />
                    {!reduce && (
                      <circle
                        r="5.5"
                        fill={e.color}
                        style={{ filter: `drop-shadow(0 0 6px ${e.color})` }}
                      >
                        <animateMotion
                          dur={`${e.dur * 1.6}s`}
                          begin={`${e.begin}s`}
                          repeatCount="indefinite"
                          path={e.d}
                        />
                      </circle>
                    )}
                  </g>
                ))}
                {NODES.map((n) => {
                  const on = n.id === activeId;
                  return (
                    <g
                      key={n.id}
                      role="button"
                      tabIndex={0}
                      aria-pressed={on}
                      aria-label={`${n.title}: ${n.sub}`}
                      data-testid={`node-${n.id}`}
                      transform={`translate(${n.x} ${n.y})`}
                      className="cursor-pointer outline-none focus-visible:[&>rect]:stroke-brand-500"
                      onMouseEnter={() => setActiveId(n.id)}
                      onFocus={() => setActiveId(n.id)}
                      onClick={() => setActiveId(n.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActiveId(n.id);
                        }
                      }}
                    >
                      <rect
                        width={NODE_W}
                        height={NODE_H}
                        rx="14"
                        fill={on ? n.accent : 'url(#aws-node)'}
                        stroke={on ? n.accent : '#ffffff'}
                        strokeWidth="2"
                        filter="url(#aws-shadow)"
                        style={{ transition: 'fill 200ms' }}
                      />
                      <rect
                        x="12"
                        y="14"
                        width="6"
                        height={NODE_H - 28}
                        rx="3"
                        fill={on ? '#ffffff' : n.accent}
                      />
                      <text
                        x="30"
                        y="28"
                        fontSize="16"
                        fontWeight="650"
                        fill={on ? '#ffffff' : '#0b0f14'}
                      >
                        {n.title}
                      </text>
                      <text x="30" y="47" fontSize="12" fill={on ? '#ffffffcc' : '#4b5563'}>
                        {n.sub}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
            <p className="mt-2 px-2 text-[13px] text-ink-400">
              Blue: hazard reports and warnings on the fast path. Teal: identity, metrics. Amber:
              workflows. Violet: state and data.
            </p>
          </div>
          <div
            className="glass-dark min-h-[220px] self-start rounded-[22px] p-6 text-white sm:p-8"
            aria-live="polite"
            data-testid="aws-detail"
          >
            <p className="label-caps text-white/60">What it does here</p>
            <p className="mt-3 text-[28px] font-light leading-tight tracking-tight">
              {active.name}
            </p>
            <p className="mt-4 text-[16px] leading-relaxed text-white/85">{active.job}</p>
            {activeNode && (
              <p className="mt-5 text-[13px] text-white/50">
                Selected in the diagram: {activeNode.title}
              </p>
            )}
          </div>
        </div>
      </Reveal>
      <Reveal className="mt-8">
        <p className="label-caps mb-3 text-ink-400">All {COUNT_TEXT.toLowerCase()} services</p>
        <div className="flex flex-wrap gap-2" role="list" aria-label="AWS services">
          {LAYERS.flatMap((l) => l.services).map((s) => (
            <button
              key={s.id}
              role="listitem"
              type="button"
              aria-pressed={s.id === activeId}
              data-testid={`aws-${s.id}`}
              onMouseEnter={() => setActiveId(s.id)}
              onFocus={() => setActiveId(s.id)}
              onClick={() => setActiveId(s.id)}
              className={cn(
                'btn3d min-h-10 rounded-[10px] px-3 text-[14px] font-medium',
                s.id === activeId ? 'btn3d-primary' : 'btn3d-glass',
              )}
            >
              {s.name}
            </button>
          ))}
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
