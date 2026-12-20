# Kohra Kavach

**Invisible brake lights for India's fog highways.** When a vehicle stops in fog, every phone behind it on the same carriageway hears a warning, in Hindi or English, in about a second. No new hardware, no new car.

Built for WeMakeDevs **Winter Hacks** (17-20 Dec 2026), run entirely on AWS.

- **Live app:** https://main.d25ilx3ub7036y.amplifyapp.com (no sign-in)
- **Judges' 90-second guide:** [docs/judging-guide.md](docs/judging-guide.md)
- **Demo video:** link added to the submission form (YouTube, 3 minutes or less)

| Try this | Where |
|---|---|
| The story in 45 seconds, with narration: fog, a truck stops, the pile-up, then the same fog with Kavach and how the warning travels through AWS | [home page](https://main.d25ilx3ub7036y.amplifyapp.com/#story), section 02; the film plays when it is on screen (add `?cinema=1` for a clean 16:9 frame; `npm run film -w @kk/web` renders it frame by frame to an MP4 with sound) |
| 300 simulated vehicles through the real AWS pipeline | [`/control`](https://main.d25ilx3ub7036y.amplifyapp.com/control), press **Run Ghost Fleet** |
| The driver's screen | [`/drive`](https://main.d25ilx3ub7036y.amplifyapp.com/drive) on a phone (location permission needed) |
| 16,800 simulated fog crashes, with confidence intervals | `/lab`, **Monte Carlo** tab |
| Every constant and where it comes from | `/lab`, **Parameters & Sources** tab |

---

## The problem

Fog turns one stopped vehicle into a pile-up. A driver behind cannot see it until they are 20 to 50 m away, but at 80 km/h a car needs about 95 m to stop (1.5 s reaction, 4 m/s² braking).

- **14,583** people died in road crashes in fog or mist in India in 2022 (MoRTH, *Road Accidents in India 2022*).
- **13** people died in the pile-up on the Yamuna Expressway near Mathura on **16 December 2025** (news reports).
- India's draft vehicle-to-vehicle standard **AIS-230** includes an emergency brake alert, but would cover only **new vehicles from October 2028** (draft standard). Everything already on the road is left out.

## What Kohra Kavach does

It brings that protection to the vehicles already on the road, on the phone the driver already has. It is a web app (PWA) with four surfaces:

1. **Drive** (`/drive`): a navigation-style screen for a phone on the dashboard. It shows speed, the physics-based **safe speed for the current fog**, and a hazard-ahead bar. It speaks alerts from a pre-recorded Hindi and English voice library, can search a destination and route to it (Amazon Location), and dims to a night palette after sunset. Detection runs on the phone: sensor fusion (GPS plus accelerometer), map matching to the correct carriageway, and a hard-brake / stopped detector.
2. **Control Room** (`/control`): a tilted satellite map of the real road with 3D vehicles, pulsing hazards, the warning wave travelling back along the road, flow-speed strip, fog bands, KPIs and an incident feed. The **Ghost Fleet** button starts 300 simulated vehicles on the Yamuna Expressway through the real AWS pipeline.
3. **Fog Lab** (`/lab`): an interactive 3D simulator. Same fog and same random seed, without and with Kavach, side by side, with sliders, a Monte Carlo tab (results of 16,800 runs on AWS) and a Parameters & Sources tab.
4. **Landing** (`/`): the story, the sourced numbers, the AWS stack and an honest-limits section.

Two ideas keep it useful on day one:

- **Safe speed needs no network.** The phone computes the speed at which you can stop within what you can see. The very first user gets value.
- **We stop the chain, not the first bump.** We do not claim to save the first vehicle. We protect the 3rd to the 30th.

## Architecture

```mermaid
flowchart LR
  subgraph EDGE["Phones and clients"]
    DRIVE["Drive PWA<br/>GPS + motion, Kalman + CUSUM,<br/>HMM map matching,<br/>alert physics + voice"]
    CTRL["Control Room<br/>deck.gl 3D over MapLibre"]
    LAB["Fog Lab<br/>three.js + Monte Carlo charts"]
  end

  subgraph HOST["Hosting and identity"]
    AMP["AWS Amplify Hosting<br/>HTTPS, no CloudFront in our account"]
    COG["Amazon Cognito<br/>Identity Pool: anonymous guests"]
  end

  subgraph RT["AWS IoT Core: MQTT 5 over WSS"]
    REP(["rep: hazard reports"])
    HAZ(["haz: fused hazards, retained"])
    TEL(["tel: telemetry"])
    FLOWT(["flow, fog: retained"])
    LAT(["lat: latency samples"])
  end

  subgraph PROC["Confirm path and streaming"]
    FUS["Lambda: fusion<br/>log-odds confidence, queue tail"]
    DDB[("DynamoDB<br/>hazards, reports, flow, fog, runs<br/>TTL")]
    EB["EventBridge bus kavach-events<br/>IncidentOpened"]
    KDS["Kinesis Data Streams"]
    FLOWL["Lambda: flow analysis<br/>space-mean speed, shockwaves"]
    FOGL["Lambda: fog ingest<br/>METAR + Open-Meteo"]
    SCH["EventBridge Scheduler<br/>1 min tick, 10 min fog"]
    FH["Data Firehose"]
    S3L[("S3 data lake<br/>14 days")]
    CW["CloudWatch metrics<br/>fast and confirm latency"]
  end

  subgraph SIM["Simulation: Step Functions"]
    API["API Gateway HTTP API /v1"]
    SFM["Monte Carlo<br/>Distributed Map, 16,800 runs"]
    SFS["Scenario workflow"]
    SIMB["Lambda: sim batches<br/>shared core simulator"]
    GHOST["Lambda: Ghost Fleet<br/>300 vehicles, IDM physics"]
    S3A[("S3 assets and results")]
  end

  LOC["Amazon Location Service<br/>satellite + light maps, places, routes"]
  POLLY["Amazon Polly<br/>Hindi + English voice clips<br/>generated at build time"]
  CDK["AWS CDK<br/>8 stacks, one command"]

  AMP --> DRIVE
  AMP --> CTRL
  AMP --> LAB
  COG -.credentials.-> DRIVE
  COG -.credentials.-> CTRL
  DRIVE ==>|"FAST PATH ~0.2 s"| REP
  REP ==>|"phones behind"| DRIVE
  DRIVE --> TEL
  DRIVE --> LAT
  REP -->|IoT Rule| FUS
  FUS --> DDB
  FUS -->|republish| HAZ
  FUS --> EB
  HAZ -->|"CONFIRM PATH"| DRIVE
  REP -->|IoT Rule| KDS
  TEL -->|IoT Rule| KDS
  KDS --> FLOWL --> FLOWT
  KDS --> FH --> S3L
  SCH --> FUS
  SCH --> FOGL --> FLOWT
  FLOWT --> DRIVE
  LAT -->|IoT Rule| CW
  HAZ --> CTRL
  TEL --> CTRL
  CTRL --> API
  LAB --> API
  API --> SFM --> SIMB --> S3A
  API --> SFS --> GHOST
  GHOST -->|"publish like phones"| REP
  GHOST --> TEL
  S3A --> LAB
  LOC --> DRIVE
  LOC --> CTRL
  POLLY -.mp3 library.-> AMP
  CDK -.defines all.-> RT
```

### Two paths for every alert

| Path | Route | Why |
|---|---|---|
| **Fast path** | phone, IoT Core, phones behind. No server in the loop. | Earliest possible warning. Works even if every Lambda fails. |
| **Confirm path** | IoT Rule, fusion Lambda, DynamoDB, retained `haz` topic, phones | Combines several reports into a confidence, tracks the moving tail of the queue, and clears hazards when traffic flows again. |

Other paths: **flow** (telemetry, Kinesis, flow Lambda, retained flow state), **lake** (Kinesis, Firehose, S3) and **simulation** (API Gateway, Step Functions, Lambda).

## AWS services and what each one does

| Service | Job in Kohra Kavach |
|---|---|
| **AWS IoT Core** | The real-time mesh. MQTT 5 over WebSockets for every phone and the Control Room. Retained messages hold the current hazard, flow and fog state. Rules route reports to Lambda, Kinesis and CloudWatch. |
| **Amazon Cognito** (Identity Pool) | Anonymous guest credentials for drivers, scoped by IAM to connect, publish reports and telemetry, and subscribe to the topics ahead. No accounts. |
| **AWS Lambda** (Node.js 22) | Fusion engine, flow analysis, fog ingest, API handlers, the Ghost Fleet runner and the Monte Carlo simulation batches. |
| **Amazon DynamoDB** | Hazards, reports (dedupe), flow, fog and run state, with TTL so nothing lingers. |
| **Amazon Kinesis Data Streams** | Buffers reports and telemetry for the flow analyser and the lake. Provisioned, one shard. |
| **Amazon Data Firehose** and **Amazon S3** | Streams every message into a data lake (gzip JSON lines, 14-day expiry). S3 also holds simulation results and the opt-in flight recordings. |
| **AWS Step Functions** | The **Monte Carlo** workflow (a Distributed Map of 168 children, 100 runs each, with an explicit concurrency limit and retries), the **Scenario** workflow that runs the Ghost Fleet, and the **incident** workflow (email, wait for the operator's acknowledgement, escalate). |
| **Amazon SNS** | Emails of the incident workflow (incident opened, suspected accident, dispatch request). In this prototype they go to a demo inbox that stands in for the control room. |
| **Amazon Cognito** (User Pool) | Operator sign-in for the Control Room. The acknowledge route requires its token and the `operators` group. |
| **Amazon EventBridge** (bus and Scheduler) | Scheduler runs the fusion tick (1 min) and fog ingest (10 min). The `kavach-events` bus carries `IncidentOpened` events. |
| **Amazon API Gateway** (HTTP API) | `/v1`: time sync, corridors, current state, run start and status, recording uploads. Throttled per route. |
| **Amazon Location Service** | Satellite and light vector maps (MapLibre), destination search (Places) and car routes (Routes), using a referrer-restricted API key. |
| **Amazon Polly** | Neural Hindi (hi-IN) and Indian English (en-IN) voice, Kajal. About 30 clips per language are synthesised once at build time and cached offline in the PWA. |
| **AWS Amplify Hosting** | HTTPS hosting of the PWA, deployed as a zip by a script. |
| **Amazon CloudWatch** and **AWS X-Ray** | Alert-latency metrics (fast and confirm) written straight from IoT Rules; logs and traces for the Lambdas and workflows. |
| **AWS CDK / CloudFormation / IAM** | Eight stacks (`KkWeb`, `KkData`, `KkRealtime`, `KkMaps`, `KkWorkflows`, `KkPipeline`, `KkIncidents`, `KkApi`), least-privilege role per function, cdk-nag checks, every resource tagged `project=kohra-kavach`. `cdk destroy` removes everything. |

Not used on purpose: EC2, VPC and NAT, load balancers, RDS, OpenSearch, SageMaker. It is serverless apart from one small Kinesis shard, so almost nothing sits idle.

Also deployed (stack `KkIncidents`): an operator incident workflow. When vehicles stop together an incident opens and an email goes out (Amazon SNS); the nodal officer signs in (Amazon Cognito user pool) and acknowledges it in the Control Room; an incident nobody acknowledges escalates, and a suspected accident (vehicles still stopped after a minute) sends a dispatch-request email by itself if the officer does not answer (AWS Step Functions). In this prototype the emails go to a demo inbox that stands in for the control room.

## The maths

All constants live in one typed parameter registry (`packages/core/src/params`), each with a unit, range and provenance (literature, regulation, physics, engineering choice or measured). Every alert has a "Why this alert?" panel that shows the inputs.

**Stopping distance and fog safe speed.** With reaction time $t_r = 1.5$ s and braking $b$:

$$D(v) = v\,t_r + \frac{v^2}{2b}, \qquad v_{safe}(V) = b\left(-t_r + \sqrt{t_r^2 + \frac{2V}{b}}\right)$$

$v_{safe}$ is the speed at which you can stop within the visibility $V$. With $b = 4$ m/s²: $V = 50$ m gives 54 km/h, $V = 30$ m gives 38 km/h.

**Moving-queue time-to-tail.** A pile-up's tail moves upstream at speed $w \le 0$. The time for a follower at speed $v$ to reach it, and the effective distance, are

$$t^* = \frac{s_{tail} - s_{me}}{v - w}, \qquad d_{eff} = v\,t^*$$

Alert levels (advisory, warning, critical) are computed every second from $t^*$, $d_{eff}$ and the stopping distances, never from fixed distances.

**HMM map matching** (Newson and Krumm). Candidate positions on each carriageway within 35 m; emission $\propto \exp\!\big(-\tfrac12 (d/\sigma_z)^2\big)$, transition $\propto \exp\!\big(-|\Delta s_{route} - \Delta_{gc}|/\beta\big)$, plus a heading term. This is what keeps the opposite carriageway and a flyover above from raising false alarms.

**Kalman filter and CUSUM detection.** A Kalman filter on $[v, a]$ fuses GPS speed and the accelerometer projected on the learned forward axis. A CUSUM integrates "speed lost faster than normal braking":

$$g_k = \max\big(0,\; g_{k-1} + (-\hat a_k - \kappa)\,\Delta t\big), \qquad \text{alarm if } g_k > h \text{ and } \hat v \ge 8 \text{ m/s}$$

A vehicle that stays below 1 m/s for 4 s on a matched carriageway is reported as stopped.

**Log-odds fusion** on the server. Confidence of a hazard decays with time constant $\tau = 180$ s and is confirmed above 0.8:

$$L(t) = \sum_i w_i\, r_i\, e^{-(t - t_i)/\tau}, \qquad p = \sigma(L)$$

with weights per report kind (stopped 1.5, hard brake 1.0, slowdown 0.6, manual fog 0.3) and a reliability $r_i$ per reporter. The queue tail speed is a least-squares slope over the last 60 s.

**IDM fog simulation.** The Intelligent Driver Model, $\dot v = a\big[1 - (v/v_0)^\delta - (s^*/s)^2\big]$ with $s^* = s_0 + vT + v\Delta v/(2\sqrt{ab})$, is made able to crash by three things: **visibility-limited perception** (a leader is seen only inside the visibility), a **lognormal reaction delay** and **braking capped** on a wet road. Equipped vehicles get the alert after a latency sampled from our measured distribution, then comply 85% of the time. Fog on screen follows Koschmieder's law, $\sigma = 3.912/V$. Calibration notes and the sanity checks (clear air gives about zero collisions) are in [`packages/core/src/sim/CALIBRATION.md`](packages/core/src/sim/CALIBRATION.md).

## Measured results

**Alert latency** (software rehearsal against the deployed AWS stack, `tools/rehearsal`: three anonymous guest clients, one stops, one follows 60 m behind, one is on the opposite carriageway):

| Path | p50 | p95 |
|---|---|---|
| Fast path (phone to IoT Core to phone) | about 190 ms | about 240 ms |
| Confirm path (fusion Lambda, DynamoDB, retained topic) | | about 350 ms |

The opposite-carriageway client receives nothing from the rehearsal.

**Monte Carlo on AWS** (16,800 simulated crashes: 7 adoption levels x 4 visibilities x 3 traffic densities x 200 seeds, same seeds at every adoption level, 95% bootstrap confidence intervals; raw result in [`apps/web/src/features/lab/data/aws-monte-carlo.json`](apps/web/src/features/lab/data/aws-monte-carlo.json)). Three-lane carriageway, a truck stops in fog, 20 vehicles per km per lane:

| Visibility 30 m, adoption | Collisions per run | Largest chain (vehicles) |
|---|---|---|
| 0% | 17.4 | 9.3 |
| 30% | 6.9 | 5.1 |
| 100% | 1.46 | 2.1 |

At 30 m visibility, full adoption cuts collisions from 17.4 to 1.46 (**-92%**). At 50 m visibility: 1.88 to 0.29. In clear air the model produces almost no collisions. **All of these are simulated results, labelled as such in the app.**

## Privacy

- **Normal journeys record nothing.** Drive mode keeps no track of your trip. A full flight recorder exists only in an admin Test mode.
- **No accounts, no names, no phone numbers.** Drivers are anonymous guests; the trip id (`sid`) is random and rotates.
- Server-side data expires: hazards and reports **24 hours** (DynamoDB TTL), flow 1 hour, fog 6 hours, the data lake **14 days**.
- The server never trusts identity inside a message. IoT Rules add the broker's own client id and time.

## Honest limits

- A **driver aid**, not a certified safety system. A warning can be late, wrong or missed.
- A **prototype on a handful of mapped roads** (the Yamuna Expressway and a few test roads, built from OpenStreetMap). Other roads are not covered yet.
- The **phone must stay on screen** (a PWA cannot track in the background), with mobile data. Safe speed still works offline.
- Value grows with adoption: a queue is reported only if a vehicle running the app is in it.
- GPS is good to about 5 to 10 m. Fog visibility is estimated from airport observations, a weather model and driver taps.
- Vehicle models are stylised CC0 models. The scripted drive, Ghost Fleet and Fog Lab are **simulations** and carry SIMULATED or DEMO badges.
- Only a small real two-vehicle road test (a car and a motorbike, on a divided highway and residential streets in an Indian city) was done. Its recordings are replayed in the test suite. No claim about real-world crash reduction is made.

## Repository layout

| Path | What it is |
|---|---|
| `apps/web` | React + Vite PWA: landing, Drive, Control Room, Fog Lab |
| `packages/core` | Shared TypeScript library with tests: protocol (zod), geo, detect, alert, fusion, flow, fog, sim, parameter registry |
| `services` | Lambda handlers: fusion, flow, fog, API, Ghost Fleet, Monte Carlo |
| `infra` | AWS CDK app (8 stacks) with assertion tests |
| `tools` | `corridor` (OSM to road JSON), `voice` (Polly clips), `web-config`, `deploy-web`, `rehearsal` (latency test), `replay`, `smoke` |
| `data/corridors` | Road geometry (ODbL) |
| `tests/e2e/playwright` | Browser tests, also used to capture the demo video |

## Run it locally

Needs Node 22 or newer.

```bash
npm ci
npm run typecheck
npm test                       # core, services, infra, web tests
npm run dev -w @kk/web         # http://localhost:5173
```

The web app reads `apps/web/public/config.json` (endpoints, never committed). `apps/web/public/config.example.json` shows the shape. Without a config the landing page, the Fog Lab simulation and the Monte Carlo tab (computed in the browser, labelled) still work.

## Deploy your own copy

You need an AWS account, credentials for it, and a CDK bootstrap in `ap-south-1`. Set your account id in `infra/cdk.json` (`kk:account`) and your site origin in `kk:mapReferers`.

```bash
cd infra
npx cdk bootstrap
npx cdk deploy --all                              # KkWeb, KkData, KkRealtime, KkMaps, KkWorkflows, KkPipeline, KkIncidents, KkApi
cd ..
npx tsx tools/web-config/build.ts                 # stack outputs -> apps/web/public/config.json
npm run build -w @kk/web
npx tsx tools/deploy-web/deploy.ts                # zip upload to Amplify Hosting
npx tsx tools/rehearsal/e2e.ts                    # latency + isolation test against your stack
npx tsx tools/voice/build.ts                      # (optional) regenerate the Polly voice clips
cd infra && npx cdk destroy --all                 # tear everything down
```

Everything is serverless and pay-per-use. The Kinesis shard is the only always-on item (a few dollars a month); destroy the stacks when you are done.

## Built with AI

**Built with Claude Code (Anthropic) as an AI pair-programmer**, as the hackathon rules ask us to disclose. Claude Code helped write code, tests, infrastructure and documentation under the author's direction. All architecture decisions, field testing and review were done by the team.

## Credits and licences

- Code: **MIT** ([LICENSE](LICENSE)).
- Road geometry and maps: **© OpenStreetMap contributors**, ODbL 1.0 ([data/corridors/LICENSE-ODbL](data/corridors/LICENSE-ODbL)).
- 3D vehicle models: **Kenney Car Kit**, CC0.
- Explainer film sky: **Kloofendal Misty Morning (Pure Sky)** HDRI by Greg Zaal, [Poly Haven](https://polyhaven.com/a/kloofendal_misty_morning_puresky), CC0.
- Explainer film road surface: **Asphalt 02** textures by Rob Tuytel, [Poly Haven](https://polyhaven.com/a/asphalt_02), CC0. The film's vehicles, road furniture and effects are built in code (no third-party models).
- Explainer film sound: narration by **Amazon Polly** (voice Kajal, neural, English and Hindi); the phone's spoken alert is the app's own Polly voice clips; the ambience and effects (road bed, impacts, chimes, whoosh) are synthesised with ffmpeg by `apps/web/scripts/build-film-audio.ts` (no third-party recordings).
- Fonts: Archivo, JetBrains Mono, Noto Sans Devanagari (SIL Open Font License) via Fontsource.
- Fog observations: aviationweather.gov METAR; weather model: Open-Meteo.
- Open-source libraries: React, Vite, three.js, deck.gl, MapLibre GL, mqtt.js, Recharts, zod, AWS SDK and CDK.
