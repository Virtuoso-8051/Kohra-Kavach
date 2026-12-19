/**
 * The Kohra Kavach architecture as data: every tile, pipe and walk-through step of the home page
 * architecture view. Derived from infra/lib/** and services/src/**; each AWS tile names the file
 * and the text that creates the resource (graph.test.ts checks them against the code), so the
 * picture cannot drift from what is deployed.
 */
import { B, CX, CY, GRID, GX, GY, R, X, type Cell, type Move, type Port } from './geometry';

export type LayerId = 'realtime' | 'officer' | 'data' | 'platform';

export interface Layer {
  id: LayerId;
  label: string;
  hint: string;
  color: string;
}

/** Colour = the kind of traffic in the pipe. */
export const LAYERS: readonly Layer[] = [
  {
    id: 'realtime',
    label: 'Real-time path',
    hint: 'hazard reports and warnings',
    color: '#0e76ff',
  },
  {
    id: 'officer',
    label: 'Officer & incidents',
    hint: 'workflow, emails, acknowledge',
    color: '#f08c00',
  },
  {
    id: 'data',
    label: 'Data & analytics',
    hint: 'stream, lake, fog, simulations',
    color: '#7c6cf0',
  },
  {
    id: 'platform',
    label: 'Platform',
    hint: 'identity, hosting, maps, voice, operations',
    color: '#0fa697',
  },
];
export const LAYER_COLOR: Record<LayerId, string> = Object.fromEntries(
  LAYERS.map((l) => [l.id, l.color]),
) as Record<LayerId, string>;

export type ServiceId =
  | 'iot'
  | 'cognito'
  | 'apigw'
  | 'lambda'
  | 'sfn'
  | 'eb'
  | 'sns'
  | 'ddb'
  | 'kinesis'
  | 'firehose'
  | 's3'
  | 'location'
  | 'polly'
  | 'amplify'
  | 'cw'
  | 'xray'
  | 'cdk'
  | 'iam'
  | 'budgets';

export interface Service {
  id: ServiceId;
  name: string;
  /** What the service does in this project, in one or two sentences. */
  job: string;
}

/** Every AWS service in use. The headline count is the length of this list. */
export const SERVICES: readonly Service[] = [
  {
    id: 'iot',
    name: 'AWS IoT Core',
    job: 'MQTT over WebSockets for all real-time traffic. The phone-to-phone fast path runs here with no function in the middle; retained messages hold the current hazard, flow and fog state; eight rules route messages onward.',
  },
  {
    id: 'cognito',
    name: 'Amazon Cognito',
    job: 'Anonymous guest credentials for drivers, scoped to their own topics (identity pool), and operator sign-in for the Control Room (user pool with an operators group).',
  },
  {
    id: 'apigw',
    name: 'Amazon API Gateway',
    job: 'One HTTP API with eleven routes: clock sync, live state, corridors, flight-recorder uploads, simulation runs, the incident list and the operator acknowledgement (Cognito JWT authorizer).',
  },
  {
    id: 'lambda',
    name: 'AWS Lambda',
    job: 'Twenty functions on arm64: fusion of hazard reports, flow analysis, fog ingest, one handler per API route, the incident workflow tasks, the Ghost Fleet and the Monte Carlo batches.',
  },
  {
    id: 'sfn',
    name: 'AWS Step Functions',
    job: 'Three workflows: the incident workflow (email, wait for acknowledge, escalate, suspected accident, dispatch, close), the Ghost Fleet scenario, and the distributed Monte Carlo of 16,800 simulated crashes.',
  },
  {
    id: 'eb',
    name: 'Amazon EventBridge',
    job: 'The kavach-events bus starts the incident workflow when a hazard is confirmed. EventBridge Scheduler runs the fusion tick every minute and the fog ingest every ten minutes.',
  },
  {
    id: 'sns',
    name: 'Amazon SNS',
    job: 'Email to the nodal officer: new incident, escalation when nobody acknowledges, suspected accident, and the dispatch request.',
  },
  {
    id: 'ddb',
    name: 'Amazon DynamoDB',
    job: 'Seven on-demand tables with TTL: hazards, reports, incidents, fog, flow, runs and rate limits. Conditional writes keep fusion correct under concurrency.',
  },
  {
    id: 'kinesis',
    name: 'Kinesis Data Streams',
    job: 'One provisioned shard that buffers telemetry and reports, partitioned by carriageway, for flow analysis and the data lake.',
  },
  {
    id: 'firehose',
    name: 'Amazon Data Firehose',
    job: 'Delivers the stream to S3 as compressed JSON lines every 60 seconds, partitioned by date and hour.',
  },
  {
    id: 's3',
    name: 'Amazon S3',
    job: 'Three private buckets: the data lake, simulation results with after-action incident reports, and flight recordings uploaded by phones.',
  },
  {
    id: 'location',
    name: 'Amazon Location Service',
    job: 'Map tiles and satellite imagery, place search and car routes, called from the browser with a referrer-restricted key.',
  },
  {
    id: 'polly',
    name: 'Amazon Polly',
    job: 'Hindi and English voice clips (neural voice Kajal), generated once at build time and cached offline in the app.',
  },
  {
    id: 'amplify',
    name: 'AWS Amplify Hosting',
    job: 'HTTPS hosting of this web app, with security headers and single-page routing.',
  },
  {
    id: 'cw',
    name: 'Amazon CloudWatch',
    job: 'Alert latency metrics for the fast and the confirm path, written straight from IoT rules, plus structured logs of every function, rule and workflow.',
  },
  {
    id: 'xray',
    name: 'AWS X-Ray',
    job: 'Active tracing on every function and all three workflows.',
  },
  {
    id: 'cdk',
    name: 'AWS CDK',
    job: 'All infrastructure as code: eight CloudFormation stacks, checked by cdk-nag, one command to deploy and one to destroy.',
  },
  {
    id: 'iam',
    name: 'AWS IAM',
    job: 'One least-privilege role per function, and a guest role limited to the driver topics.',
  },
  {
    id: 'budgets',
    name: 'AWS Budgets',
    job: 'A monthly cost budget on the account, so the project can never surprise its owner.',
  },
];

export type IconId =
  | 'phone'
  | 'phones'
  | 'mail'
  | 'monitor'
  | 'cloud'
  | 'user'
  | 'shield'
  | 'globe'
  | 'voice'
  | 'map'
  | 'bucket'
  | 'radio'
  | 'chart'
  | 'route'
  | 'stream'
  | 'hose'
  | 'fn'
  | 'clock'
  | 'table'
  | 'bus'
  | 'workflow'
  | 'bell'
  | 'gateway'
  | 'grid'
  | 'ghost'
  | 'code'
  | 'key'
  | 'trace'
  | 'wallet';

/** Where a tile's claim comes from: text that must exist in a file of this repository. */
export interface Evidence {
  file: string;
  has: string;
}

export interface ArchNode {
  id: string;
  kind: 'device' | 'external' | 'aws';
  /** AWS service (aws tiles only). */
  service?: ServiceId;
  /** Small line above the title: the AWS service, or who owns the device. */
  kicker: string;
  /** Tile title: the role it plays here. */
  name: string;
  /** One line on the tile. */
  job: string;
  icon: IconId;
  /** Colour of the tile's accent, and the layer toggles that keep it lit. */
  layer: LayerId;
  layers: readonly LayerId[];
  cell: Cell;
  /** What it does here. */
  does: string;
  inputs: readonly string[];
  outputs: readonly string[];
  /** Why this service and not something else. */
  why: string;
  evidence: readonly Evidence[];
  /** Set in the AWS account, not by this repository's code (shown as such). */
  outsideCode?: string;
}

const PIPELINE = 'infra/lib/stacks/pipeline-stack.ts';
const INCIDENTS = 'infra/lib/stacks/incidents-stack.ts';
const WORKFLOWS = 'infra/lib/stacks/workflows-stack.ts';
const API = 'infra/lib/stacks/api-stack.ts';
const DATA = 'infra/lib/stacks/data-stack.ts';
const REALTIME = 'infra/lib/stacks/realtime-stack.ts';

export const NODES: readonly ArchNode[] = [
  // ------------------------------------------------------------------ people and devices
  {
    id: 'phone-ahead',
    kind: 'device',
    kicker: 'Driver ahead',
    name: 'Phone ahead',
    job: 'detects the sudden stop itself',
    icon: 'phone',
    layer: 'realtime',
    layers: ['realtime', 'data', 'platform'],
    cell: { col: 0, row: 0 },
    does: 'The driver app, installed from the browser. GPS and motion sensors feed a Kalman filter and a CUSUM brake detector on the phone; a stop becomes a hazard report. A flight recorder keeps every sample for replay.',
    inputs: ['GPS and motion sensors', 'Guest credentials from Cognito'],
    outputs: [
      'Hazard reports on kk/v1/rep',
      'Telemetry about once a second on kk/v1/tel',
      'Flight-recorder chunks to S3',
    ],
    why: 'No extra hardware: the phone already in the vehicle has every sensor needed.',
    evidence: [
      { file: 'packages/core/src/detect/detector.ts', has: 'cusum' },
      { file: 'apps/web/src/lib/recorder/uploader.ts', has: 'chunks' },
    ],
  },
  {
    id: 'phones-behind',
    kind: 'device',
    kicker: 'Drivers behind',
    name: 'Phones behind',
    job: 'same road, same way: warned by voice',
    icon: 'phones',
    layer: 'realtime',
    layers: ['realtime'],
    cell: { col: 7, row: 0 },
    does: 'The same app on every following phone. It subscribes to the road bands ahead of it on its own carriageway, so a report reaches it straight from the broker. It speaks the warning with the distance and shows a safe speed computed on the phone.',
    inputs: ['Reports of phones ahead (fast path)', 'Retained hazard, flow and fog state'],
    outputs: ['Spoken warning and distance countdown', 'Latency samples on kk/v1/lat'],
    why: 'Per-band topics mean the broker does the filtering: the opposite carriageway receives nothing.',
    evidence: [
      {
        file: 'packages/core/src/protocol/topics.ts',
        has: 'rep: (corridor: string, cw: string, band: number)',
      },
      { file: 'apps/web/src/lib/audio/voiceLibrary.ts', has: 'manifest' },
    ],
  },
  {
    id: 'officer-inbox',
    kind: 'device',
    kicker: 'Nodal officer',
    name: 'Email inbox',
    job: 'incident, escalation, accident, dispatch',
    icon: 'mail',
    layer: 'officer',
    layers: ['officer'],
    cell: { col: 7, row: 3 },
    does: 'The nodal officer receives an email for every new incident, a second one if nobody acknowledges in 120 seconds, an accident alert, and the dispatch request for fire brigade and ambulance. In this demo the dispatch request goes to the same inbox.',
    inputs: ['Emails from Amazon SNS'],
    outputs: ['A link back to the Control Room'],
    why: 'Email needs nothing installed and reaches an officer who is away from the desk.',
    evidence: [{ file: INCIDENTS, has: 'new EmailSubscription(email)' }],
  },
  {
    id: 'control-room',
    kind: 'device',
    kicker: 'Nodal officer',
    name: 'Control Room',
    job: 'live map, incidents, Acknowledge',
    icon: 'monitor',
    layer: 'officer',
    layers: ['officer', 'data'],
    cell: { col: 7, row: 4 },
    does: "The officer's view: every protected vehicle as a live dot, hazards and incidents as they happen, and the Acknowledge button. It also starts Ghost Fleet runs; the Fog Lab next to it starts Monte Carlo runs.",
    inputs: [
      'Live hazards and the incident feed from IoT Core',
      'Incident list and state from the API',
    ],
    outputs: ['Acknowledgement with a Cognito token', 'Ghost Fleet and Monte Carlo requests'],
    why: 'One web app for drivers and officers: nothing separate to install or host.',
    evidence: [
      { file: 'packages/core/src/protocol/topics.ts', has: 'ops/incidents' },
      { file: 'apps/web/src/features/control/ghostFleet.ts', has: 'scenarios' },
    ],
  },
  {
    id: 'weather',
    kind: 'external',
    kicker: 'Outside AWS',
    name: 'Weather feeds',
    job: 'airport METAR and Open-Meteo',
    icon: 'cloud',
    layer: 'data',
    layers: ['data'],
    cell: { col: 1, row: 1 },
    does: 'Public weather sources outside AWS: airport visibility reports (METAR) and hourly visibility, temperature, dew point and wind from Open-Meteo.',
    inputs: ['Requests from the fog function'],
    outputs: ['Visibility along each corridor'],
    why: 'Airports measure visibility with instruments, every half hour, for free.',
    evidence: [
      { file: 'services/src/fog/handler.ts', has: 'aviationweather.gov' },
      { file: 'services/src/fog/handler.ts', has: 'api.open-meteo.com' },
    ],
  },

  // ------------------------------------------------------------------ on every phone
  {
    id: 'cognito-guests',
    kind: 'aws',
    service: 'cognito',
    kicker: 'Amazon Cognito',
    name: 'Guest identities',
    job: 'anonymous, driver topics only',
    icon: 'user',
    layer: 'platform',
    layers: ['realtime', 'platform'],
    cell: { col: 0, row: 1 },
    does: 'An identity pool that gives each phone temporary credentials with no account and no sign-up. The role allows MQTT on the kk/v1 driver topics only, connecting only as its own identity, and never retained publishes.',
    inputs: ['A phone opening Drive mode'],
    outputs: ['Temporary, topic-scoped AWS credentials'],
    why: 'Drivers stay anonymous, yet every connection is authenticated and limited by IAM.',
    evidence: [
      { file: REALTIME, has: "new CfnIdentityPool(this, 'GuestIdentityPool'" },
      { file: 'infra/lib/iot-policy.ts', has: 'GuestConnectAsOwnIdentity' },
    ],
  },
  {
    id: 'amplify',
    kind: 'aws',
    service: 'amplify',
    kicker: 'AWS Amplify',
    name: 'Hosting',
    job: 'serves the web app over HTTPS',
    icon: 'globe',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 0, row: 2 },
    does: 'Hosts the installable web app: Drive mode, Control Room and Fog Lab, with security headers and single-page routing. The voice clips ship with it and are cached for offline use.',
    inputs: ['A build uploaded by the deploy tool', 'Voice clips from Polly'],
    outputs: ['The app, on any phone or laptop'],
    why: 'Managed HTTPS hosting with no servers and no distribution to maintain.',
    evidence: [{ file: 'infra/lib/stacks/web-stack.ts', has: "new CfnApp(this, 'App'" }],
  },
  {
    id: 'polly',
    kind: 'aws',
    service: 'polly',
    kicker: 'Amazon Polly',
    name: 'Voice clips',
    job: 'Hindi and English, built once',
    icon: 'voice',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 0, row: 3 },
    does: 'Speaks every warning. The clips are generated once at build time with the neural voice Kajal, then cached in the app, so a warning is spoken instantly even with no network.',
    inputs: ['The phrase list of the app'],
    outputs: ['MP3 clips in Hindi and English'],
    why: 'A natural Indian voice, with zero latency and zero cost at run time.',
    evidence: [
      { file: 'tools/voice/build.ts', has: 'SynthesizeSpeechCommand' },
      { file: 'tools/voice/build.ts', has: "const VOICE = 'Kajal'" },
    ],
  },
  {
    id: 'location',
    kind: 'aws',
    service: 'location',
    kicker: 'Amazon Location',
    name: 'Maps and routes',
    job: 'tiles, place search, car routes',
    icon: 'map',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 0, row: 4 },
    does: 'Map tiles and satellite imagery for Drive mode and the Control Room, destination search and car routes, called from the browser with a key that works only from this site.',
    inputs: ['Tile, place and route requests from the app'],
    outputs: ['Maps, search results, routes'],
    why: 'Maps inside the same AWS account, with no third-party key to manage.',
    evidence: [
      { file: 'infra/lib/stacks/maps-stack.ts', has: "new CfnAPIKey(this, 'MapsApiKey'" },
      { file: 'infra/lib/stacks/maps-stack.ts', has: 'geo-routes:CalculateRoutes' },
    ],
  },
  {
    id: 's3-recordings',
    kind: 'aws',
    service: 's3',
    kicker: 'Amazon S3',
    name: 'Flight recordings',
    job: 'presigned uploads, kept 30 days',
    icon: 'bucket',
    layer: 'platform',
    layers: ['platform', 'data'],
    cell: { col: 0, row: 5 },
    does: 'Receives flight-recorder chunks straight from the phone through presigned POSTs. Each upload is locked to one key, one content type and five minutes. Objects expire after 30 days.',
    inputs: ['Presigned uploads from phones'],
    outputs: ['Recordings for replay and analysis'],
    why: 'Uploads go directly to storage: no function in the data path.',
    evidence: [
      { file: DATA, has: "privateBucket('Recordings'" },
      { file: API, has: "'/v1/recordings/{recordingId}/chunks'" },
    ],
  },

  // ------------------------------------------------------------------ real-time core
  {
    id: 'iot-core',
    kind: 'aws',
    service: 'iot',
    kicker: 'MQTT broker · the hub',
    name: 'AWS IoT Core',
    job: 'kk/v1: rep · haz · tel · flow · fog · ops · lat',
    icon: 'radio',
    layer: 'realtime',
    layers: ['realtime', 'officer', 'data'],
    cell: { col: 3, row: 0, span: 2 },
    does: 'The hub. Phones publish reports (QoS 1) and telemetry over MQTT on WebSockets. The broker delivers a report directly to every phone subscribed to those road bands: that is the fast path, with no function in the middle. Hazard, flow and fog state are retained, so a phone that joins late is told at once.',
    inputs: [
      'Reports and telemetry from phones',
      'Retained state from the fusion, flow and fog functions',
      'Simulated traffic from the Ghost Fleet',
    ],
    outputs: [
      'Warnings to phones behind',
      'Messages to eight rules',
      'Live feed to the Control Room',
    ],
    why: 'A managed broker at any scale, with per-topic IAM, retained messages and rules built in.',
    evidence: [
      { file: REALTIME, has: "endpointType: 'iot:Data-ATS'" },
      { file: 'packages/core/src/protocol/topics.ts', has: 'kk/v1/rep/{corridor}/{cw}/{band}' },
    ],
  },
  {
    id: 'iot-rules',
    kind: 'aws',
    service: 'iot',
    kicker: 'AWS IoT Core',
    name: 'Rules engine',
    job: 'eight SQL rules route every message',
    icon: 'route',
    layer: 'realtime',
    layers: ['realtime', 'data'],
    cell: { col: 3, row: 1 },
    does: "Eight rules. One sends hazard reports to the fusion function with the broker's own receive time and caller identity. Five copy telemetry, reports, hazards, latency samples and the incident feed into Kinesis. Two write alert latency straight into CloudWatch.",
    inputs: ['Every message on kk/v1'],
    outputs: ['Fusion function', 'Kinesis stream', 'CloudWatch metrics'],
    why: 'Routing in the broker: no glue code, and identity comes from the broker, never from the payload.',
    evidence: [
      { file: PIPELINE, has: "rule('FusionReportsRule'" },
      { file: PIPELINE, has: "rule('TelemetryStreamRule'" },
      { file: PIPELINE, has: 'MetricRule`' },
    ],
  },
  {
    id: 'fn-fusion',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Fusion',
    job: 'confirms the hazard, keeps it retained',
    icon: 'fn',
    layer: 'realtime',
    layers: ['realtime', 'officer'],
    cell: { col: 3, row: 2 },
    does: 'Fusion of hazard reports: the confirm path. It validates each report, rate-limits each phone, fuses reports into one hazard per carriageway with an optimistic write, publishes the hazard bands retained, and raises IncidentOpened. A tick every minute decays old evidence and keeps one environment warm.',
    inputs: ['Hazard reports from the IoT rule', 'A tick from EventBridge Scheduler'],
    outputs: [
      'Retained hazard bands on kk/v1/haz',
      'IncidentOpened on the event bus',
      'Hazard, report and rate-limit rows',
    ],
    why: 'Scales to zero between fog events and to thousands of reports during one.',
    evidence: [
      { file: PIPELINE, has: "new KkFunction(this, 'Fusion'" },
      { file: 'services/src/fusion/handler.ts', has: 'applyReport' },
    ],
  },
  {
    id: 'dynamodb',
    kind: 'aws',
    service: 'ddb',
    kicker: 'Amazon DynamoDB',
    name: 'State tables',
    job: 'seven tables, on demand, with TTL',
    icon: 'table',
    layer: 'data',
    layers: ['realtime', 'officer', 'data'],
    cell: { col: 4, row: 2 },
    does: 'All state: Hazards, Reports, Incidents, Fog, Flow, Runs and RateLimit. On-demand billing, TTL on every table, and conditional writes so two functions can never both win the same update.',
    inputs: ['Fusion and flow functions', 'Incident workflow tasks', 'API handlers'],
    outputs: ['Current state for fusion, the API and the workflows'],
    why: 'Single-digit-millisecond reads on the alert path, and nothing to pay while the road is clear.',
    evidence: [
      { file: DATA, has: "table('Hazards'" },
      { file: DATA, has: "table('RateLimit')" },
      { file: DATA, has: 'BillingMode.PAY_PER_REQUEST' },
    ],
  },
  {
    id: 'cloudwatch',
    kind: 'aws',
    service: 'cw',
    kicker: 'Amazon CloudWatch',
    name: 'Latency metrics',
    job: 'fast and confirm path, logs',
    icon: 'chart',
    layer: 'data',
    layers: ['data', 'platform'],
    cell: { col: 2, row: 1 },
    does: 'Phones report how long each warning took. Two IoT rules turn those samples into the metrics AlertLatencyMsFast and AlertLatencyMsConfirm. Every function, rule and workflow also logs here, with two weeks of retention.',
    inputs: ['Latency samples through IoT rules', 'Logs of every function and workflow'],
    outputs: ['Latency percentiles of the fast and the confirm path'],
    why: 'The number that matters, alert latency, is measured end to end on real phones.',
    evidence: [
      { file: 'infra/lib/pipeline-rules.ts', has: 'AlertLatencyMs' },
      { file: PIPELINE, has: 'cloudwatchMetric' },
    ],
  },

  // ------------------------------------------------------------------ stream and lake
  {
    id: 'kinesis',
    kind: 'aws',
    service: 'kinesis',
    kicker: 'Amazon Kinesis',
    name: 'Data stream',
    job: 'one shard, ordered per road side',
    icon: 'stream',
    layer: 'data',
    layers: ['data'],
    cell: { col: 4, row: 1 },
    does: 'Buffers every message for 24 hours. Telemetry and reports are partitioned by corridor and carriageway, so one carriageway is always processed in order by one invocation.',
    inputs: ['Five IoT rules'],
    outputs: ['Flow function (telemetry only)', 'Firehose (everything)'],
    why: 'Ordered, replayable batches for flow analysis; a provisioned shard has no minimum account charge.',
    evidence: [
      { file: PIPELINE, has: "new Stream(this, 'Stream'" },
      { file: PIPELINE, has: 'StreamMode.PROVISIONED' },
    ],
  },
  {
    id: 'firehose',
    kind: 'aws',
    service: 'firehose',
    kicker: 'Amazon Data Firehose',
    name: 'Archive delivery',
    job: 'GZIP JSON lines every 60 s',
    icon: 'hose',
    layer: 'data',
    layers: ['data'],
    cell: { col: 5, row: 1 },
    does: 'Reads the stream and writes compressed JSON lines to the lake every 60 seconds, under raw/dt=…/hr=…/.',
    inputs: ['The Kinesis stream'],
    outputs: ['Partitioned objects in the data lake'],
    why: 'A managed archive with no code: anything can be investigated or replayed later.',
    evidence: [{ file: PIPELINE, has: "new CfnDeliveryStream(this, 'Archive'" }],
  },
  {
    id: 's3-lake',
    kind: 'aws',
    service: 's3',
    kicker: 'Amazon S3',
    name: 'Data lake',
    job: 'every message, by date and hour',
    icon: 'bucket',
    layer: 'data',
    layers: ['data'],
    cell: { col: 6, row: 1 },
    does: 'The raw history of the road: telemetry, reports, hazards, latency samples and incident events, one JSON object per line, kept 14 days.',
    inputs: ['Firehose'],
    outputs: ['Files ready for analysis'],
    why: 'Cheap, durable history with a lifecycle rule instead of a cleanup job.',
    evidence: [
      { file: PIPELINE, has: "new Bucket(this, 'Lake'" },
      { file: PIPELINE, has: 'LAKE_RETENTION_DAYS = 14' },
    ],
  },
  {
    id: 'fn-flow',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Traffic flow',
    job: 'queue and shockwave speed',
    icon: 'fn',
    layer: 'data',
    layers: ['data', 'realtime'],
    cell: { col: 5, row: 2 },
    does: 'Reads telemetry from Kinesis in batches, keeps a sliding window per carriageway and computes the traffic state: where the queue is and how fast the shockwave travels back. It publishes that retained, and tells fusion when vehicles pass a hazard.',
    inputs: ['Telemetry batches from Kinesis'],
    outputs: ['Retained flow state on kk/v1/flow', 'Flow rows and passing evidence in DynamoDB'],
    why: 'Stream batches turn hundreds of phones into one small function call per second.',
    evidence: [
      { file: PIPELINE, has: "new KkFunction(this, 'Flow'" },
      { file: PIPELINE, has: 'new KinesisEventSource(this.stream' },
      { file: 'packages/core/src/flow/analyze.ts', has: 'shockwave' },
    ],
  },

  // ------------------------------------------------------------------ fog watch
  {
    id: 'scheduler',
    kind: 'aws',
    service: 'eb',
    kicker: 'Amazon EventBridge',
    name: 'Scheduler',
    job: 'every minute, every 10 min',
    icon: 'clock',
    layer: 'data',
    layers: ['data', 'realtime'],
    cell: { col: 2, row: 2 },
    does: 'Two schedules: every minute a tick to the fusion function (decay, expiry, republish), and every ten minutes the fog ingest.',
    inputs: ['Time'],
    outputs: ['Fusion tick', 'Fog ingest run'],
    why: 'Timers without a server, each with its own retry policy.',
    evidence: [
      { file: PIPELINE, has: "new Schedule(this, 'TickEveryMinute'" },
      { file: PIPELINE, has: "new Schedule(this, 'FogEveryTenMinutes'" },
    ],
  },
  {
    id: 'fn-fog',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Fog ingest',
    job: 'visibility per road band',
    icon: 'fn',
    layer: 'data',
    layers: ['data'],
    cell: { col: 1, row: 2 },
    does: 'Every ten minutes it reads airport METAR reports and Open-Meteo, estimates visibility for each band of each corridor, stores it and publishes it retained, so every phone knows the fog ahead and its safe speed.',
    inputs: ['A schedule every ten minutes', 'METAR and Open-Meteo'],
    outputs: ['Retained fog state on kk/v1/fog', 'Fog rows in DynamoDB'],
    why: 'Fog changes slowly: a small scheduled function is all it takes.',
    evidence: [
      { file: PIPELINE, has: "new KkFunction(this, 'Fog'" },
      { file: 'services/src/fog/handler.ts', has: 'estimateFog' },
    ],
  },

  // ------------------------------------------------------------------ incidents
  {
    id: 'bus',
    kind: 'aws',
    service: 'eb',
    kicker: 'Amazon EventBridge',
    name: 'Event bus',
    job: 'kavach-events: IncidentOpened',
    icon: 'bus',
    layer: 'officer',
    layers: ['officer'],
    cell: { col: 3, row: 3 },
    does: 'The fusion and flow functions put IncidentOpened on the kavach-events bus. One rule starts the incident workflow, with retries for an hour.',
    inputs: ['IncidentOpened from fusion and flow'],
    outputs: ['A workflow execution'],
    why: 'The alert path never waits for the officer path: they are decoupled by an event.',
    evidence: [
      { file: PIPELINE, has: "EVENT_BUS_NAME = 'kavach-events'" },
      { file: INCIDENTS, has: "new Rule(this, 'IncidentOpenedRule'" },
    ],
  },
  {
    id: 'sfn-incident',
    kind: 'aws',
    service: 'sfn',
    kicker: 'AWS Step Functions',
    name: 'Incident workflow',
    job: 'acknowledge, escalate, dispatch',
    icon: 'workflow',
    layer: 'officer',
    layers: ['officer'],
    cell: { col: 4, row: 3 },
    does: 'One execution per hazard. It records the incident and emails the officer, then runs two branches in parallel: wait up to 120 seconds for an acknowledgement or escalate; and check the hazard every 15 seconds. A suspected accident emails the officer, waits 90 seconds, then requests fire brigade and ambulance, by the officer or automatically. When the road clears it writes an after-action report.',
    inputs: ['IncidentOpened from the event bus', "The officer's acknowledgement (task token)"],
    outputs: [
      'Emails through SNS',
      'Incident events for the Control Room',
      'An after-action report in S3',
    ],
    why: 'Waiting minutes for a human costs nothing, and every decision is visible in the execution history.',
    evidence: [
      { file: INCIDENTS, has: "INCIDENT_WORKFLOW_NAME = 'IncidentWorkflow'" },
      { file: INCIDENTS, has: 'IntegrationPattern.WAIT_FOR_TASK_TOKEN' },
      { file: INCIDENTS, has: "'DispatchAuto'" },
    ],
  },
  {
    id: 'fn-incident',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Incident tasks',
    job: 'record, check, escalate, close',
    icon: 'fn',
    layer: 'officer',
    layers: ['officer'],
    cell: { col: 5, row: 3 },
    does: "The workflow's hands: writes the incident row (one per hazard), publishes OPEN, ESCALATED and CLOSED to the Control Room feed, re-reads the fused hazard, and writes the after-action summary.",
    inputs: ['Task calls from the workflow'],
    outputs: ['Incident rows', 'Events on kk/v1/ops/incidents', 'After-action report'],
    why: 'Small, single-purpose tasks keep the workflow readable.',
    evidence: [{ file: INCIDENTS, has: "new KkFunction(this, 'IncidentSteps'" }],
  },
  {
    id: 'sns',
    kind: 'aws',
    service: 'sns',
    kicker: 'Amazon SNS',
    name: 'Officer alerts',
    job: 'emails the nodal officer',
    icon: 'bell',
    layer: 'officer',
    layers: ['officer'],
    cell: { col: 6, row: 3 },
    does: 'The topic kavach-incident-alerts. The workflow publishes to it directly, with no function in between: new incident, escalation, suspected accident and dispatch request.',
    inputs: ['Publish tasks of the workflow'],
    outputs: ['Email to every subscribed officer'],
    why: 'Fan-out to any number of officers, and more channels later without touching the workflow.',
    evidence: [
      { file: INCIDENTS, has: "ALERT_TOPIC_NAME = 'kavach-incident-alerts'" },
      { file: INCIDENTS, has: 'new SnsPublish(this, id' },
    ],
  },
  {
    id: 'cognito-operators',
    kind: 'aws',
    service: 'cognito',
    kicker: 'Amazon Cognito',
    name: 'Operator sign-in',
    job: 'user pool, operators group',
    icon: 'shield',
    layer: 'platform',
    layers: ['officer', 'platform'],
    cell: { col: 7, row: 5 },
    does: 'A user pool for officers: email sign-in, no self sign-up, accounts created by an administrator, one group called operators. Its token is what the API accepts for an acknowledgement.',
    inputs: ['Officer sign-in from the Control Room'],
    outputs: ['A signed token (JWT)'],
    why: 'Only a named officer can acknowledge: drivers stay anonymous, operators do not.',
    evidence: [
      { file: INCIDENTS, has: "new UserPool(this, 'Operators'" },
      { file: INCIDENTS, has: "OPERATORS_GROUP = 'operators'" },
    ],
  },

  // ------------------------------------------------------------------ API and simulations
  {
    id: 'apigw',
    kind: 'aws',
    service: 'apigw',
    kicker: 'HTTP API · /v1',
    name: 'Amazon API Gateway',
    job: 'eleven routes · throttled · Cognito JWT for operators',
    icon: 'gateway',
    layer: 'platform',
    layers: ['officer', 'data', 'platform'],
    cell: { col: 3, row: 5, span: 2 },
    does: 'One HTTP API under /v1: time, state, corridors, recordings, montecarlo, scenarios, runs (status, result, stop), incidents, and the operator acknowledgement behind a Cognito JWT authorizer. The stage is throttled, and the two routes that start paid compute to two requests a minute.',
    inputs: ['Phones, the Control Room and the Fog Lab'],
    outputs: ['One function per route'],
    why: 'HTTP APIs are the cheapest front door, with JWT checks and throttling built in.',
    evidence: [
      { file: API, has: "new HttpApi(this, 'HttpApi'" },
      { file: API, has: 'new HttpUserPoolAuthorizer(' },
      { file: API, has: "'/v1/incidents/{id}/ack'" },
    ],
  },
  {
    id: 'fn-api',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'API handlers',
    job: 'eleven functions, one per route',
    icon: 'fn',
    layer: 'platform',
    layers: ['officer', 'data', 'platform'],
    cell: { col: 3, row: 4 },
    does: 'One least-privilege function per route: the server clock for phone clock sync, the current state, presigned uploads, starting and reading simulation runs, the incident list, and the acknowledgement that resumes the waiting workflow.',
    inputs: ['Requests from API Gateway'],
    outputs: ['State from DynamoDB', 'Workflow starts', 'Acknowledgement to the incident workflow'],
    why: "One role per route: a bug in one handler cannot reach another handler's data.",
    evidence: [
      { file: API, has: "new KkFunction(this, 'Time'" },
      { file: INCIDENTS, has: "new KkFunction(this, 'AckIncident'" },
      { file: WORKFLOWS, has: "new KkFunction(this, 'StartMonteCarlo'" },
    ],
  },
  {
    id: 'sfn-montecarlo',
    kind: 'aws',
    service: 'sfn',
    kicker: 'AWS Step Functions',
    name: 'Monte Carlo',
    job: 'Distributed Map: 16,800 runs',
    icon: 'grid',
    layer: 'data',
    layers: ['data'],
    cell: { col: 4, row: 4 },
    does: 'Monte Carlo at scale: it expands the grid into 16,800 runs in S3, fans them out with a Distributed Map in batches of 100 with explicit concurrency, then aggregates the results with bootstrap confidence intervals.',
    inputs: ['A request from the Fog Lab through the API'],
    outputs: ['168 parallel batches', 'One result file in S3'],
    why: 'Thousands of parallel simulations with retries, and no cluster to run.',
    evidence: [
      { file: WORKFLOWS, has: "new DistributedMap(this, 'SimBatches'" },
      { file: WORKFLOWS, has: 'RUNS_PER_BATCH = 100' },
    ],
  },
  {
    id: 'fn-sim',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Sim batches',
    job: 'prepare, 168 batches, aggregate',
    icon: 'fn',
    layer: 'data',
    layers: ['data'],
    cell: { col: 5, row: 4 },
    does: 'Three functions: prepare the run list, simulate one batch of fog crashes on a full vCPU (the same simulator as the Fog Lab), and aggregate everything with confidence intervals.',
    inputs: ['Batches from the Distributed Map'],
    outputs: ['Batch results', 'The final result file'],
    why: 'Pure compute that runs for minutes a month: pay for those minutes only.',
    evidence: [
      { file: WORKFLOWS, has: "new KkFunction(this, 'SimBatch'" },
      { file: WORKFLOWS, has: "new KkFunction(this, 'McAggregate'" },
    ],
  },
  {
    id: 's3-assets',
    kind: 'aws',
    service: 's3',
    kicker: 'Amazon S3',
    name: 'Results, reports',
    job: 'simulations and incident reports',
    icon: 'bucket',
    layer: 'data',
    layers: ['data', 'officer'],
    cell: { col: 6, row: 4 },
    does: 'A private bucket for Monte Carlo run lists and results, Ghost Fleet reports, and the after-action summary of every incident. Results are read only through the API.',
    inputs: ['Simulation functions', 'Incident workflow tasks'],
    outputs: ['Results for the Fog Lab', 'After-action reports'],
    why: 'Large results do not belong in a database, and the bucket never has to be public.',
    evidence: [
      { file: DATA, has: "privateBucket('Assets'" },
      { file: INCIDENTS, has: "INCIDENT_REPORT_PREFIX = 'incidents/'" },
    ],
  },
  {
    id: 'sfn-scenario',
    kind: 'aws',
    service: 'sfn',
    kicker: 'AWS Step Functions',
    name: 'Ghost Fleet run',
    job: 'run the fleet, then report',
    icon: 'workflow',
    layer: 'data',
    layers: ['data'],
    cell: { col: 5, row: 5 },
    does: 'Runs the Ghost Fleet for up to 14 minutes, then a report step that checks the fusion audit rows and writes the result. A failed run is marked and its lock released.',
    inputs: ['A request from the Control Room through the API'],
    outputs: ['A Ghost Fleet run', 'A scenario report'],
    why: 'A long demo run with a clean stop and a guaranteed final report.',
    evidence: [{ file: WORKFLOWS, has: "new StateMachine(this, 'Scenario'" }],
  },
  {
    id: 'fn-fleet',
    kind: 'aws',
    service: 'lambda',
    kicker: 'AWS Lambda',
    name: 'Ghost Fleet',
    job: 'virtual vehicles, real pipeline',
    icon: 'ghost',
    layer: 'data',
    layers: ['data'],
    cell: { col: 6, row: 5 },
    does: "Simulates hundreds of vehicles on real corridor geometry in wall-clock time and publishes their telemetry and reports into IoT Core, marked as demo. Fusion trusts them only because the broker asserts this function's role.",
    inputs: ['A run from the scenario workflow'],
    outputs: ['Simulated telemetry and reports on kk/v1/tel and kk/v1/rep'],
    why: 'The whole pipeline can be shown under load without a single real car.',
    evidence: [
      { file: WORKFLOWS, has: "new KkFunction(this, 'Fleet'" },
      { file: 'services/src/workflows/fleet.ts', has: "src:'ghost'" },
    ],
  },

  // ------------------------------------------------------------------ platform strip
  {
    id: 'cdk',
    kind: 'aws',
    service: 'cdk',
    kicker: 'AWS CDK',
    name: 'Stacks as code',
    job: 'eight stacks, cdk-nag',
    icon: 'code',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 2, row: 6 },
    does: 'Every resource on this page is defined in TypeScript and deployed as eight CloudFormation stacks. cdk-nag checks all of them; each finding is fixed or carries a written reason.',
    inputs: ['The infra folder of the repository'],
    outputs: ['The whole deployment, and a clean teardown'],
    why: 'One command to deploy, one to destroy, and a diff for every change.',
    evidence: [
      { file: 'infra/lib/app.ts', has: 'new AwsSolutionsChecks(app' },
      { file: 'infra/lib/config.ts', has: "incidents: 'KkIncidents'" },
    ],
  },
  {
    id: 'iam',
    kind: 'aws',
    service: 'iam',
    kicker: 'AWS IAM',
    name: 'Least privilege',
    job: 'one role per function',
    icon: 'key',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 3, row: 6 },
    does: 'Each function has its own role with only the actions and resources it needs. Guests can publish reports, telemetry and latency, subscribe to the driver topics, and nothing else.',
    inputs: ['Policies written next to each resource'],
    outputs: ['Permissions for every function, rule and guest'],
    why: 'The blast radius of any bug or leaked credential is one topic or one table.',
    evidence: [
      { file: 'infra/lib/iot-policy.ts', has: 'GuestPublishReportsTelemetryLatency' },
      { file: 'infra/lib/kk-function.ts', has: 'addToRolePolicy' },
    ],
  },
  {
    id: 'xray',
    kind: 'aws',
    service: 'xray',
    kicker: 'AWS X-Ray',
    name: 'Tracing',
    job: 'functions, workflows',
    icon: 'trace',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 4, row: 6 },
    does: 'Active tracing on all twenty functions and all three workflows, so a slow alert can be followed hop by hop.',
    inputs: ['Trace segments from functions and workflows'],
    outputs: ['End-to-end traces'],
    why: 'When latency is the product, you need to see where each millisecond goes.',
    evidence: [
      { file: 'infra/lib/kk-function.ts', has: 'tracing: Tracing.ACTIVE' },
      { file: INCIDENTS, has: 'tracingEnabled: true' },
    ],
  },
  {
    id: 'budgets',
    kind: 'aws',
    service: 'budgets',
    kicker: 'AWS Budgets',
    name: 'Spend alert',
    job: 'monthly cost budget',
    icon: 'wallet',
    layer: 'platform',
    layers: ['platform'],
    cell: { col: 5, row: 6 },
    does: 'A monthly cost budget on the AWS account. The stack is fully serverless, so an idle day costs close to nothing; the budget is the safety net.',
    inputs: ["The account's billing data"],
    outputs: ['An alert before the spend limit'],
    why: 'A student project must never surprise its owner with a bill.',
    evidence: [],
    outsideCode: 'Set in the AWS account console, not by the CDK app.',
  },
];

export const NODE_BY_ID: ReadonlyMap<string, ArchNode> = new Map(NODES.map((n) => [n.id, n]));

// --------------------------------------------------------------------- pipes

export interface ArchEdge {
  id: string;
  from: Port;
  to: Port;
  /** Moves between the two ports (the pipe runs in the gutters). */
  via?: readonly Move[];
  layer: LayerId;
  /** Text printed on the floor next to the pipe. */
  label?: string;
  /** The headline pipe: drawn thicker, with more particles. */
  hero?: boolean;
  /** Put the label on the longest horizontal run instead of the longest run. */
  labelOnRow?: boolean;
  /** Traffic in both directions (request and response, or read and write). */
  both?: boolean;
  /** What travels through it, for the tests and the tooltip. */
  carries: string;
}

const RAIL = { api: 16, rec: 30, maps: 44, app: 58 } as const;
/** Lanes under the grid for the two long HTTP pipes. */
const LANE1 = B(5) + 22;
const LANE2 = B(5) + 40;
const RIGHT_RAIL = GRID.width - 22;
const IOT_L = X(3);
const IOT_R = R(4);

export const EDGES: readonly ArchEdge[] = [
  // ---- real-time path (blue)
  {
    id: 'rep-publish',
    layer: 'realtime',
    hero: true,
    from: { node: 'phone-ahead', side: 'r', off: -14 },
    to: { node: 'iot-core', side: 'l', off: -14 },
    label: 'kk/v1/rep · tel   MQTT over WebSockets, QoS 1',
    carries: 'hazard reports and telemetry',
  },
  {
    id: 'fanout',
    layer: 'realtime',
    hero: true,
    from: { node: 'iot-core', side: 'r', off: -14 },
    to: { node: 'phones-behind', side: 'l', off: -14 },
    label: 'fan-out to the bands behind · retained haz · flow · fog',
    carries: 'the warning: reports and retained hazard bands',
  },
  {
    id: 'iot-to-rules',
    layer: 'realtime',
    from: { node: 'iot-core', side: 'b', at: CX(3) },
    to: { node: 'iot-rules', side: 't' },
    carries: 'every kk/v1 message',
  },
  {
    id: 'rules-fusion',
    layer: 'realtime',
    from: { node: 'iot-rules', side: 'b' },
    to: { node: 'fn-fusion', side: 't' },
    carries: 'hazard reports with broker receive time and principal',
  },
  {
    id: 'fusion-ddb',
    layer: 'realtime',
    both: true,
    from: { node: 'fn-fusion', side: 'r' },
    to: { node: 'dynamodb', side: 'l' },
    carries: 'fusion state, report audit, rate limits',
  },
  {
    id: 'fusion-haz',
    layer: 'realtime',
    from: { node: 'fn-fusion', side: 'l', off: -22 },
    via: [{ x: GX(2) }, { y: GY(0) }, { x: IOT_L + 34 }],
    to: { node: 'iot-core', side: 'b', at: IOT_L + 34 },
    label: 'retained kk/v1/haz',
    carries: 'retained hazard bands',
  },

  // ---- identity and app delivery (teal)
  {
    id: 'guest-creds',
    layer: 'platform',
    both: true,
    from: { node: 'phone-ahead', side: 'b' },
    to: { node: 'cognito-guests', side: 't' },
    carries: 'guest credentials',
  },
  {
    id: 'app-delivery',
    layer: 'platform',
    from: { node: 'amplify', side: 'l' },
    via: [{ x: RAIL.app }, { y: CY(0) + 24 }],
    to: { node: 'phone-ahead', side: 'l', off: 24 },
    carries: 'the web app and its voice clips',
  },
  {
    id: 'voice-clips',
    layer: 'platform',
    from: { node: 'polly', side: 't' },
    to: { node: 'amplify', side: 'b' },
    carries: 'voice clips, built once',
  },
  {
    id: 'maps',
    layer: 'platform',
    both: true,
    from: { node: 'location', side: 'l' },
    via: [{ x: RAIL.maps }, { y: CY(0) + 8 }],
    to: { node: 'phone-ahead', side: 'l', off: 8 },
    carries: 'map tiles, places, routes',
  },
  {
    id: 'rec-upload',
    layer: 'platform',
    from: { node: 'phone-ahead', side: 'l', off: -8 },
    via: [{ x: RAIL.rec }, { y: CY(5) }],
    to: { node: 's3-recordings', side: 'l' },
    carries: 'flight-recorder chunks (presigned POST)',
  },
  {
    id: 'phone-api',
    layer: 'platform',
    both: true,
    from: { node: 'phone-ahead', side: 'l', off: -24 },
    via: [{ x: RAIL.api }, { y: LANE1 }, { x: IOT_L + 44 }],
    to: { node: 'apigw', side: 'b', at: IOT_L + 44 },
    label: 'GET /v1/time · state · corridors   POST /v1/recordings',
    labelOnRow: true,
    carries: 'clock sync, state, corridors, upload presign',
  },
  {
    id: 'api-fns',
    layer: 'platform',
    both: true,
    from: { node: 'apigw', side: 't', at: CX(3) },
    to: { node: 'fn-api', side: 'b' },
    carries: 'one function per route',
  },
  {
    id: 'ops-signin',
    layer: 'platform',
    both: true,
    from: { node: 'control-room', side: 'b' },
    to: { node: 'cognito-operators', side: 't' },
    carries: 'operator sign-in, signed token',
  },
  {
    id: 'jwt-check',
    layer: 'platform',
    from: { node: 'cognito-operators', side: 'b' },
    via: [{ y: LANE1 }, { x: IOT_R - 30 }],
    to: { node: 'apigw', side: 'b', at: IOT_R - 30 },
    label: 'JWT authorizer',
    carries: 'token verification',
  },

  // ---- data and analytics (violet)
  {
    id: 'rules-kinesis',
    layer: 'data',
    from: { node: 'iot-rules', side: 'r' },
    to: { node: 'kinesis', side: 'l' },
    carries: 'telemetry, reports, hazards, latency, incident feed',
  },
  {
    id: 'kinesis-firehose',
    layer: 'data',
    from: { node: 'kinesis', side: 'r' },
    to: { node: 'firehose', side: 'l' },
    carries: 'every record',
  },
  {
    id: 'firehose-lake',
    layer: 'data',
    from: { node: 'firehose', side: 'r' },
    to: { node: 's3-lake', side: 'l' },
    carries: 'GZIP JSON lines every 60 s',
  },
  {
    id: 'kinesis-flow',
    layer: 'data',
    from: { node: 'kinesis', side: 'b', off: 44 },
    via: [{ y: GY(1) }, { x: CX(5) }],
    to: { node: 'fn-flow', side: 't' },
    carries: 'telemetry batches',
  },
  {
    id: 'flow-ddb',
    layer: 'data',
    both: true,
    from: { node: 'fn-flow', side: 'l' },
    to: { node: 'dynamodb', side: 'r' },
    carries: 'flow rows, passing evidence',
  },
  {
    id: 'flow-iot',
    layer: 'data',
    from: { node: 'fn-flow', side: 'r', off: -14 },
    via: [{ x: GX(5) - 8 }, { y: GY(0) + 11 }, { x: IOT_R - 64 }],
    to: { node: 'iot-core', side: 'b', at: IOT_R - 64 },
    carries: 'retained flow state',
  },
  {
    id: 'rules-cw',
    layer: 'data',
    from: { node: 'iot-rules', side: 'l' },
    to: { node: 'cloudwatch', side: 'r' },
    carries: 'alert latency samples',
  },
  {
    id: 'sched-fusion',
    layer: 'data',
    from: { node: 'scheduler', side: 'r', off: 14 },
    to: { node: 'fn-fusion', side: 'l', off: 14 },
    carries: 'tick every minute',
  },
  {
    id: 'sched-fog',
    layer: 'data',
    from: { node: 'scheduler', side: 'l' },
    to: { node: 'fn-fog', side: 'r' },
    carries: 'run every ten minutes',
  },
  {
    id: 'weather-fog',
    layer: 'data',
    from: { node: 'weather', side: 'b' },
    to: { node: 'fn-fog', side: 't' },
    carries: 'METAR and Open-Meteo visibility',
  },
  {
    id: 'fog-iot',
    layer: 'data',
    from: { node: 'fn-fog', side: 'r', off: -22 },
    via: [{ x: GX(1) }, { y: CY(0) + 16 }],
    to: { node: 'iot-core', side: 'l', off: 16 },
    label: 'retained kk/v1/fog',
    carries: 'retained fog state',
  },
  {
    id: 'api-ddb',
    layer: 'data',
    both: true,
    from: { node: 'fn-api', side: 'l', off: -14 },
    via: [{ x: GX(2) }, { y: GY(2) + 12 }, { x: CX(4) - 44 }],
    to: { node: 'dynamodb', side: 'b', off: -44 },
    carries: 'state, incidents and runs for the API',
  },
  {
    id: 'api-mc',
    layer: 'data',
    from: { node: 'fn-api', side: 'r' },
    to: { node: 'sfn-montecarlo', side: 'l' },
    carries: 'StartExecution',
  },
  {
    id: 'mc-sim',
    layer: 'data',
    both: true,
    from: { node: 'sfn-montecarlo', side: 'r' },
    to: { node: 'fn-sim', side: 'l' },
    carries: '168 batches of 100 runs',
  },
  {
    id: 'sim-s3',
    layer: 'data',
    from: { node: 'fn-sim', side: 'r' },
    to: { node: 's3-assets', side: 'l' },
    carries: 'results with confidence intervals',
  },
  {
    id: 'api-scenario',
    layer: 'data',
    from: { node: 'fn-api', side: 'b', off: 56 },
    via: [{ y: GY(4) }, { x: CX(5) }],
    to: { node: 'sfn-scenario', side: 't' },
    label: 'StartExecution',
    carries: 'start a Ghost Fleet run',
  },
  {
    id: 'scenario-fleet',
    layer: 'data',
    both: true,
    from: { node: 'sfn-scenario', side: 'r' },
    to: { node: 'fn-fleet', side: 'l' },
    carries: 'run the fleet, then report',
  },
  {
    id: 'fleet-iot',
    layer: 'data',
    from: { node: 'fn-fleet', side: 'r', off: -14 },
    via: [{ x: GX(6) - 9 }, { y: CY(0) + 28 }],
    to: { node: 'iot-core', side: 'r', off: 28 },
    label: 'ghost tel · rep',
    carries: 'simulated telemetry and reports',
  },

  // ---- officer and incidents (amber)
  {
    id: 'fusion-bus',
    layer: 'officer',
    from: { node: 'fn-fusion', side: 'b' },
    to: { node: 'bus', side: 't' },
    carries: 'IncidentOpened',
  },
  {
    id: 'bus-sfn',
    layer: 'officer',
    from: { node: 'bus', side: 'r' },
    to: { node: 'sfn-incident', side: 'l' },
    carries: 'start one execution per hazard',
  },
  {
    id: 'sfn-steps',
    layer: 'officer',
    both: true,
    from: { node: 'sfn-incident', side: 'r' },
    to: { node: 'fn-incident', side: 'l' },
    carries: 'record, await, check, escalate, close',
  },
  {
    id: 'steps-ddb',
    layer: 'officer',
    both: true,
    from: { node: 'fn-incident', side: 't', off: -30 },
    via: [{ y: GY(2) - 6 }, { x: CX(4) + 44 }],
    to: { node: 'dynamodb', side: 'b', off: 44 },
    carries: 'incident rows, fused hazard state',
  },
  {
    id: 'steps-ops',
    layer: 'officer',
    from: { node: 'fn-incident', side: 't', off: 40 },
    via: [{ y: GY(2) + 12 }, { x: GX(5) + 8 }, { y: GY(0) - 11 }, { x: IOT_R - 26 }],
    to: { node: 'iot-core', side: 'b', at: IOT_R - 26 },
    label: 'kk/v1/ops/incidents',
    carries: 'incident events',
  },
  {
    id: 'iot-control',
    layer: 'officer',
    from: { node: 'iot-core', side: 'r', off: 7 },
    via: [{ x: GX(6) + 9 }, { y: CY(4) - 14 }],
    to: { node: 'control-room', side: 'l', off: -14 },
    label: 'live hazards · incidents',
    carries: 'live hazards, vehicles and the incident feed',
  },
  {
    id: 'sfn-sns',
    layer: 'officer',
    from: { node: 'sfn-incident', side: 'b', off: 44 },
    via: [{ y: GY(3) - 12 }, { x: CX(6) - 30 }],
    to: { node: 'sns', side: 'b', off: -30 },
    label: 'SnsPublish',
    carries: 'incident, escalation, accident and dispatch emails',
  },
  {
    id: 'sns-inbox',
    layer: 'officer',
    from: { node: 'sns', side: 'r' },
    to: { node: 'officer-inbox', side: 'l' },
    carries: 'email',
  },
  {
    id: 'steps-s3',
    layer: 'officer',
    from: { node: 'fn-incident', side: 'b', off: 30 },
    via: [{ y: GY(3) + 12 }, { x: CX(6) + 30 }],
    to: { node: 's3-assets', side: 't', off: 30 },
    carries: 'after-action report',
  },
  {
    id: 'ack-sfn',
    layer: 'officer',
    from: { node: 'fn-api', side: 't', off: 30 },
    via: [{ y: GY(3) + 12 }, { x: CX(4) - 44 }],
    to: { node: 'sfn-incident', side: 'b', off: -44 },
    label: 'SendTaskSuccess',
    carries: 'the acknowledgement resumes the workflow',
  },
  {
    id: 'ops-api',
    layer: 'officer',
    both: true,
    from: { node: 'control-room', side: 'r' },
    via: [{ x: RIGHT_RAIL }, { y: LANE2 }, { x: IOT_R - 70 }],
    to: { node: 'apigw', side: 'b', at: IOT_R - 70 },
    label: 'POST /v1/incidents/{id}/ack + Cognito token · GET /v1/incidents · POST /v1/scenarios',
    carries: 'acknowledge, incident list, Ghost Fleet',
  },
];

export const EDGE_BY_ID: ReadonlyMap<string, ArchEdge> = new Map(EDGES.map((e) => [e.id, e]));

// --------------------------------------------------------------------- floor zones

export interface Zone {
  id: string;
  label: string;
  layer: LayerId;
  /** Grid cells covered: [col0, row0, col1, row1], inclusive. */
  cells: readonly [number, number, number, number];
}

export const ZONES: readonly Zone[] = [
  { id: 'z-fast', label: 'Fast path · phone to phones', layer: 'realtime', cells: [0, 0, 7, 0] },
  { id: 'z-phone', label: 'On every phone', layer: 'platform', cells: [0, 1, 0, 5] },
  { id: 'z-fog', label: 'Fog watch', layer: 'data', cells: [1, 1, 1, 2] },
  { id: 'z-stream', label: 'Stream and lake', layer: 'data', cells: [4, 1, 6, 1] },
  { id: 'z-fusion', label: 'Fusion and state', layer: 'realtime', cells: [3, 2, 5, 2] },
  { id: 'z-incident', label: 'Incident workflow', layer: 'officer', cells: [3, 3, 6, 3] },
  { id: 'z-sim', label: 'API and simulations', layer: 'data', cells: [3, 4, 6, 5] },
  { id: 'z-officer', label: 'Nodal officer', layer: 'officer', cells: [7, 3, 7, 5] },
];

// --------------------------------------------------------------------- walk-through

export interface FlowStep {
  id: string;
  /** Short title of the step. */
  title: string;
  /** Caption shown on the page. */
  caption: string;
  /** Narration of the recorded clip: one plain sentence. */
  say: string;
  /** A measured number, when we have one. */
  metric?: { value: string; label: string };
  nodes: readonly string[];
  edges: readonly string[];
  /** Seconds the step stays on screen: the length of its narration clip plus 0.1 s. */
  dwellS: number;
}

export const STEPS: readonly FlowStep[] = [
  {
    id: 'detect',
    title: 'A stop is detected',
    caption:
      'A vehicle stops in fog. Its phone feels it: GPS and motion sensors feed a brake detector that runs on the device.',
    say: 'A vehicle stops in fog. Its phone detects it,',
    nodes: ['phone-ahead', 'cognito-guests'],
    edges: ['guest-creds'],
    dwellS: 3.46,
  },
  {
    id: 'publish',
    title: 'Report to AWS IoT Core',
    caption:
      'The phone publishes a report to AWS IoT Core over MQTT, as an anonymous Cognito guest limited to its own topics.',
    say: 'and tells AWS IoT Core, as an anonymous Cognito guest.',
    metric: { value: 'QoS 1', label: 'MQTT over WebSockets' },
    nodes: ['phone-ahead', 'cognito-guests', 'iot-core'],
    edges: ['rep-publish', 'guest-creds'],
    dwellS: 3.99,
  },
  {
    id: 'fanout',
    title: 'Phones behind are warned',
    caption:
      'IoT Core delivers it straight to the phones behind, on the same road and direction. No function in the middle. Each phone speaks the warning.',
    say: 'IoT Core warns the phones behind, on the same road and direction, in a quarter of a second.',
    metric: { value: '≈ 0.2 s', label: 'phone to phone: p50 190 ms, p95 240 ms' },
    nodes: ['iot-core', 'phones-behind'],
    edges: ['fanout'],
    dwellS: 4.83,
  },
  {
    id: 'confirm',
    title: 'The cloud confirms it',
    caption:
      'An IoT rule calls the fusion function. It fuses the reports in DynamoDB and publishes the hazard retained, so a phone that joins later is told at once.',
    say: 'Lambda confirms the hazard in DynamoDB, for late arrivals.',
    metric: { value: 'p95 ≈ 350 ms', label: 'confirm path, end to end' },
    nodes: ['iot-core', 'iot-rules', 'fn-fusion', 'dynamodb', 'scheduler'],
    edges: ['iot-to-rules', 'rules-fusion', 'fusion-ddb', 'fusion-haz', 'sched-fusion'],
    dwellS: 3.8,
  },
  {
    id: 'stream',
    title: 'Every message is streamed',
    caption:
      'Telemetry flows through Kinesis: a function measures the queue and its shockwave, Firehose archives everything to S3, and latency lands in CloudWatch.',
    say: 'Kinesis and Firehose archive every message to S3.',
    metric: { value: '60 s', label: 'stream to data lake' },
    nodes: [
      'iot-core',
      'iot-rules',
      'kinesis',
      'fn-flow',
      'firehose',
      's3-lake',
      'cloudwatch',
      'dynamodb',
    ],
    edges: [
      'rules-kinesis',
      'kinesis-flow',
      'kinesis-firehose',
      'firehose-lake',
      'flow-iot',
      'flow-ddb',
      'rules-cw',
    ],
    dwellS: 3.27,
  },
  {
    id: 'incident',
    title: 'An incident opens',
    caption:
      'A confirmed hazard goes through EventBridge to a Step Functions workflow. SNS emails the nodal officer and the Control Room lights up.',
    say: 'EventBridge starts a Step Functions workflow, and SNS emails the officer.',
    metric: { value: '1 workflow', label: 'per hazard, deduplicated' },
    nodes: [
      'fn-fusion',
      'dynamodb',
      'iot-core',
      'bus',
      'sfn-incident',
      'fn-incident',
      'sns',
      'officer-inbox',
      'control-room',
    ],
    edges: [
      'fusion-bus',
      'bus-sfn',
      'sfn-steps',
      'sfn-sns',
      'sns-inbox',
      'steps-ops',
      'iot-control',
      'steps-ddb',
    ],
    dwellS: 4.25,
  },
  {
    id: 'ack',
    title: 'Acknowledge, escalate, dispatch',
    caption:
      'The officer acknowledges through API Gateway with a Cognito sign-in. No answer in 120 seconds escalates; a suspected accident requests fire brigade and ambulance.',
    say: 'The officer acknowledges through API Gateway, or it escalates.',
    metric: { value: '120 s', label: 'to acknowledge, then escalation' },
    nodes: [
      'control-room',
      'cognito-operators',
      'apigw',
      'fn-api',
      'sfn-incident',
      'sns',
      'officer-inbox',
    ],
    edges: ['ops-signin', 'ops-api', 'jwt-check', 'api-fns', 'ack-sfn', 'sfn-sns', 'sns-inbox'],
    dwellS: 3.7,
  },
  {
    id: 'proof',
    title: 'Proven at scale',
    caption:
      'Step Functions runs 16,800 simulated fog crashes on Lambda. At 30 m visibility, full adoption cuts collisions by 92% (simulated).',
    say: 'Sixteen thousand eight hundred simulated crashes show ninety-two percent fewer collisions.',
    metric: { value: '−92%', label: 'collisions at 30 m visibility · 16,800 simulated runs' },
    nodes: ['apigw', 'fn-api', 'sfn-montecarlo', 'fn-sim', 's3-assets'],
    edges: ['api-fns', 'api-mc', 'mc-sim', 'sim-s3'],
    dwellS: 4.61,
  },
];

/** Totals shown on the platform strip (each is asserted against infra/ in graph.test.ts). */
export const TOTALS = {
  stacks: 8,
  functions: 20,
  tables: 7,
  buckets: 3,
  workflows: 3,
  iotRules: 8,
  routes: 11,
  schedules: 2,
} as const;

const COUNT_WORDS: Record<number, string> = {
  17: 'Seventeen',
  18: 'Eighteen',
  19: 'Nineteen',
  20: 'Twenty',
  21: 'Twenty-one',
  22: 'Twenty-two',
};
export const SERVICE_COUNT = SERVICES.length;
export const SERVICE_COUNT_TEXT = COUNT_WORDS[SERVICE_COUNT] ?? String(SERVICE_COUNT);

/** Tiles of one AWS service. */
export function nodesOfService(id: ServiceId): ArchNode[] {
  return NODES.filter((n) => n.service === id);
}
