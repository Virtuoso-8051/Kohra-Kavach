# Kohra Kavach (कोहरा कवच, "fog shield")

**Invisible brake lights for India's fog highways.** When a vehicle stops in fog, the phones in the vehicles behind it, on the same road and in the same direction, warn their drivers by voice, with the distance to the stop. No new hardware, no new car: one web link on the phone the driver already has, running on AWS.

[![AWS ap-south-1](https://img.shields.io/badge/AWS-ap--south--1-FF9900?logo=amazonwebservices&logoColor=white)](#how-it-works-on-aws)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](#run-it-yourself)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**[Live demo](https://main.d25ilx3ub7036y.amplifyapp.com)** (no sign-in) · **[Demo video](https://youtu.be/kyhX4NqW3UY)** · **[Judging guide (90 seconds)](docs/judging-guide.md)**

Built for the WeMakeDevs **Winter Hacks** hackathon (17 to 20 December 2026).

![Kohra Kavach home page: "Invisible brake lights for India's fog highways" over a 3D foggy highway](docs/images/hero.jpg)

## Contents

[The problem](#the-problem) · [What it does](#what-it-does-in-30-seconds) · [Real road test](#tested-on-a-real-road-20-december-2026) · [AWS architecture](#how-it-works-on-aws) · [The maths](#the-maths) · [Simulated results](#simulated-results-monte-carlo-on-aws) · [Latency](#measured-latency) · [Screens](#screens) · [Privacy and security](#privacy-and-security) · [Honest limits](#honest-limits) · [Cost](#cost) · [Run it yourself](#run-it-yourself) · [Repository](#repository-layout) · [Credits](#built-with-and-credits)

---

## The problem

Fog turns one stopped vehicle into a pile-up. A driver behind cannot see the stopped vehicle until it is 20 to 50 m away, but at 80 km/h a car needs about 95 m to stop (1.5 s reaction plus braking at 4 m/s²). The first collision is hard to prevent; the ones that follow are the ones that kill.

- **14,583 people** died in road crashes in fog or mist in India in 2022 (MoRTH, *Road Accidents in India 2022*).
- **At least 13 people** died in the pile-up on the Yamuna Expressway near Mathura on **16 December 2025** (news reports).
- India's draft vehicle-to-vehicle standard **AIS-230** includes an emergency brake warning, but it is proposed only for **new vehicles from October 2028**, with no date for vehicles already on the road.

![Three numbers: 14,583 deaths in fog in 2022, 13 dead on the Yamuna Expressway on 16 Dec 2025, AIS-230 only from Oct 2028](docs/images/problem.jpg)

## What it does, in 30 seconds

1. **The phone in the stopping vehicle notices.** A Kalman filter fuses GPS and the accelerometer; a CUSUM detector catches a hard brake, and a vehicle below 1 m/s for 4 s on a matched road counts as stopped. HMM map matching puts it on the right road and the right side of a divided road.
2. **It tells AWS IoT Core**, over MQTT on a secure WebSocket, as an anonymous guest (Amazon Cognito). The message goes to a topic for that road, direction and 2 km band.
3. **Only the phones behind it hear about it.** Each phone listens only to the bands ahead of it on its own road and direction, so the opposite carriageway and other streets stay silent. The phone speaks the warning in Hindi or English with the distance ("Caution! Stopped vehicles ahead. Slow down.", "300 metres.", "150 metres.", "Brake! Brake now!"); when to warn and when to say "Brake now" is computed from speed and stopping distance, not fixed distances.
4. **A safe speed for the fog.** Every driver sees the speed at which they could stop within what they can see, from an estimated visibility (airport METAR observations, a weather model and driver taps). It helps the very first user, before anyone else runs the app.
5. **The officer sees it too.** A Control Room shows the live road, the queue and the warning wave. When vehicles stop together, an incident opens, an email goes out (Amazon SNS), and an AWS Step Functions workflow waits for the officer to acknowledge, escalates if nobody does, and requests dispatch by itself if a suspected accident is not answered.
6. **It can be tried without a road.** The **Ghost Fleet** drives 300 virtual vehicles on the Yamuna Expressway through the real AWS pipeline. The **Fog Lab** runs the same fog twice, side by side, without and with Kavach, and a Monte Carlo study of 16,800 simulated runs on AWS Step Functions measures the effect.

## Tested on a real road (20 December 2026)

Two phones, two vehicles, a city street: a motorbike rode ahead and stopped; a car followed with the second phone on the dashboard. Both phones ran the live app against the deployed AWS stack.

| | Run 1 | Run 2 |
|---|---|---|
| Car first warned (distance to the stopped bike) | **262 m** | **284 m**, at about 42 km/h |
| "150 metres" cue | | at 149 m |
| "Brake now" | at **69 m** | at **76 m** |

- **Stop detected on the bike's phone to warning on the car's phone: about 0.23 s**, measured from both phones' own logs with clocks synchronised to AWS (uncertainty about ±0.13 s).
- At 42 km/h a car needs about 35 m to stop, so a warning at 284 m leaves roughly eight times that.
- A phone on the opposite carriageway was **not** warned.

Two days of failed tests came first (18 and 19 Dec), and each failure changed the code:

| Date | What went wrong | What we changed |
|---|---|---|
| 18 Dec | A walking test: the lead phone was warned about its own stop, and slow walkers drifted onto the wrong carriageway. | Phones ignore hazards built from their own reports; direction is held at standstill and inferred from movement. |
| 19 Dec | The car's tablet, on a phone hotspot, went offline mid-run. | An offline banner, a realtime watchdog that reconnects, and a Wi-Fi check before the drive. |
| 19 Dec | A phone in a pocket delayed its reports (a web page that is not on screen gets throttled). | A pre-drive check, a screen wake lock while driving, and the rule that the phone rides on the dashboard with the screen on. |
| 19 Dec | A GPS glitch looked like a hard brake. | A hard brake now needs two GPS fixes to agree, a stop is trusted from GPS, and stale stops are ignored. |
| 19 Dec | Following too closely, the warning came too late to help: the stop was already inside the car's stopping distance. | A physical limit, not a bug. On 20 Dec the car kept a realistic gap; the app also warns when the gap to the vehicle in front drops below 2 seconds. |

The recordings of these drives contain the owner's real location, so they are kept private and are not in this repository.

## How it works on AWS

![The live AWS architecture board from the home page: every tile is a deployed resource](docs/images/architecture-board.jpg)

*The architecture board on the [home page](https://main.d25ilx3ub7036y.amplifyapp.com/#aws) is live: press "Play the flow" to follow one stop through the system (full-screen recording view: [`/?arch=cinema`](https://main.d25ilx3ub7036y.amplifyapp.com/?arch=cinema)).*

```mermaid
flowchart LR
  LEAD["Phone ahead<br/>detects the stop"]
  BEHIND["Phones behind<br/>voice warning + distance"]

  subgraph IOT["AWS IoT Core: MQTT over WebSockets"]
    REP(["kk/v1/rep: reports"])
    TEL(["kk/v1/tel: telemetry"])
    HAZ(["kk/v1/haz: fused hazards, retained"])
    FLOWT(["kk/v1/flow, kk/v1/fog: retained"])
  end

  subgraph CONFIRM["Confirm path, streams and lake"]
    RULES["8 IoT rules"]
    FUS["Lambda: fusion<br/>log-odds, queue tail"]
    DDB[("DynamoDB<br/>7 tables, TTL")]
    KDS["Kinesis Data Streams<br/>1 shard"]
    FLOWL["Lambda: traffic flow"]
    FH["Data Firehose"]
    S3L[("S3 data lake<br/>14 days")]
    CW["CloudWatch<br/>alert latency"]
    SCH["EventBridge Scheduler<br/>1 min, 10 min"]
    FOGL["Lambda: fog ingest<br/>METAR + Open-Meteo"]
  end

  subgraph OPS["Incidents"]
    BUS["EventBridge bus<br/>IncidentOpened"]
    SFI["Step Functions<br/>incident workflow"]
    SNS["Amazon SNS<br/>email"]
  end
  OFFICER["Nodal officer<br/>Control Room + inbox"]

  subgraph SIM["API and simulation"]
    API["API Gateway HTTP API<br/>11 routes, JWT for ack"]
    SFM["Step Functions<br/>Monte Carlo, Distributed Map"]
    S3A[("S3 results")]
    SFG["Step Functions<br/>Ghost Fleet run"]
    GF["Lambda: Ghost Fleet<br/>300 virtual vehicles"]
  end
  LABW["Fog Lab"]

  subgraph APP["Delivering the app"]
    AMP["Amplify Hosting"]
    COG["Cognito<br/>guests + operators"]
    LOC["Amazon Location<br/>maps, places, routes"]
    POLLY["Polly<br/>voice clips"]
  end

  LEAD ==>|"FAST PATH ≈0.2 s"| REP ==> BEHIND
  LEAD --> TEL
  REP --> RULES
  TEL --> RULES
  RULES --> FUS --> DDB
  FUS --> HAZ ==>|"CONFIRM PATH"| BEHIND
  RULES --> KDS --> FLOWL --> FLOWT --> BEHIND
  KDS --> FH --> S3L
  RULES --> CW
  SCH --> FUS
  SCH --> FOGL --> FLOWT
  FUS --> BUS --> SFI --> SNS --> OFFICER
  HAZ --> OFFICER
  OFFICER -->|acknowledge| API --> SFI
  LABW --> API --> SFM --> S3A
  API --> SFG --> GF -->|"publishes like phones"| REP
  APP -.-> LEAD
```

### Two paths for every warning

| Path | Route | Why |
|---|---|---|
| **Fast path** | phone → IoT Core topic → phones behind. No server code in the loop. | The earliest possible warning. Keeps working even if every Lambda fails. |
| **Confirm path** | IoT rule → fusion Lambda → DynamoDB → retained `haz` topic → phones | Combines several reports into one confidence, tracks the moving tail of a queue, clears the hazard when traffic flows again, and lets a phone that joins later still see it. |

Topics are `kk/v1/{rep|haz|tel}/{corridor}/{carriageway}/{band}`, with 2 km bands, so a phone subscribes only to the stretch of road ahead of it on its own side. Other paths: **flow** (telemetry → Kinesis → flow Lambda → retained flow state), **lake** (Kinesis → Firehose → S3), **incidents** (EventBridge → Step Functions → SNS) and **simulation** (API Gateway → Step Functions → Lambda).

### The AWS services and their jobs

Nineteen services, all defined in code (AWS CDK, 8 stacks, region ap-south-1) except the budget alert. Deployed: 20 Lambda functions, 7 DynamoDB tables, 3 Step Functions workflows, 8 IoT rules, 11 API routes.

| Service | Its real job in Kohra Kavach |
|---|---|
| **AWS IoT Core** | The real-time hub. MQTT 5 over WebSockets for every phone and the Control Room; retained messages hold the current hazards, flow and fog; 8 rules send messages to Lambda, Kinesis and CloudWatch. |
| **Amazon Cognito** | Identity pool: anonymous guest credentials for drivers, limited by IAM to connecting, publishing reports and telemetry, and subscribing to the app's topics. User pool: sign-in for operators (no self sign-up, group `operators`). |
| **AWS Lambda** | Node.js 22 on arm64 (Graviton): fusion, traffic flow, fog ingest, API handlers, incident tasks, the Ghost Fleet and the Monte Carlo batches. One least-privilege role per function. |
| **Amazon DynamoDB** | On-demand tables for hazards, reports, flow, fog, runs, incidents and rate limits, all with TTL so nothing lingers. |
| **Amazon Kinesis Data Streams** | Buffers reports and telemetry, ordered per road side, for the flow analyser and the lake. One provisioned shard. |
| **Amazon Data Firehose** | Streams every message into the data lake as compressed JSON lines. |
| **Amazon S3** | The data lake (14-day expiry), simulation results and incident reports, and the opt-in flight recordings of test drives (30-day expiry). |
| **Amazon EventBridge** | Scheduler: the fusion tick every minute and fog ingest every 10 minutes. Event bus `kavach-events`: `IncidentOpened`. |
| **AWS Step Functions** | Incident workflow (email, wait for acknowledgement, escalate, suspected accident, dispatch, close); Monte Carlo (a Distributed Map of 168 batches of 100 runs, with a concurrency limit and retries); Ghost Fleet run. |
| **Amazon SNS** | The incident emails. In this prototype they go to a demo inbox that stands in for the officer. |
| **Amazon API Gateway** | HTTP API `/v1`: clock sync, roads, current state, runs, recording uploads, incidents. Throttled; the acknowledge route needs a Cognito JWT from the `operators` group. |
| **Amazon Location Service** | Map tiles (MapLibre), place search and car routes for "Where to?", through an API key restricted to the site's referrer. |
| **Amazon Polly** | Neural voice Kajal, Hindi (hi-IN) and Indian English (en-IN): 31 clips per language, generated once at build time and cached offline in the app. |
| **AWS Amplify Hosting** | HTTPS hosting of the web app, deployed as a zip by a script. |
| **Amazon CloudWatch** | Alert-latency metrics (fast and confirm path) written by an IoT rule; logs for every function and workflow. |
| **AWS X-Ray** | Tracing of the Lambda functions (Powertools for AWS Lambda) and the workflows. |
| **AWS CDK and CloudFormation** | Eight stacks (`KkWeb`, `KkData`, `KkRealtime`, `KkMaps`, `KkWorkflows`, `KkPipeline`, `KkIncidents`, `KkApi`), checked by cdk-nag, every resource tagged `project=kohra-kavach`. `cdk destroy` removes everything. |
| **AWS IAM** | One role per function with only the actions it uses; guest and operator roles scoped to their topics and routes. |
| **AWS Budgets** | A monthly spend alert (set in the console). |

Not used, on purpose: EC2, VPC and NAT gateways, load balancers, RDS, OpenSearch, SageMaker and Amazon Bedrock. Nothing in the warning path needs a model or a server.

## The maths

**Stopping distance and fog safe speed.** With reaction time $t_r = 1.5$ s (Green 2000, the figure for a *surprise* event) and braking $b = 4$ m/s²:

$$D(v) = v\,t_r + \frac{v^2}{2b}, \qquad v_{safe}(V) = b\left(-t_r + \sqrt{t_r^2 + \frac{2V}{b}}\right)$$

$v_{safe}$ is the speed at which you can stop within the visibility $V$: 54 km/h at 50 m, 38 km/h at 30 m.

**Fog on screen (Koschmieder).** Extinction $\sigma = 3.912 / V$; the Fog Lab and the film render fog with this law, so "30 m" on a slider looks like 30 m.

**Moving-queue time to reach the tail.** A queue's tail moves upstream at speed $w \le 0$ (a least-squares slope over the last 60 s). A follower at speed $v$ reaches it after

$$t^* = \frac{s_{tail} - s_{me}}{v - w}, \qquad d_{eff} = v\,t^*$$

The warning levels (advisory, warning, critical) are recomputed every second from $t^*$, $d_{eff}$ and the stopping distance.

**HMM map matching** (Newson and Krumm 2009). Candidates on every carriageway within 35 m; emission $\propto \exp\!\big(-\tfrac12 (d/\sigma_z)^2\big)$, transition $\propto \exp\!\big(-|\Delta s_{route} - \Delta_{gc}|/\beta\big)$, plus a heading term. This is what keeps the opposite carriageway and a flyover above from raising false alarms.

**Kalman filter and CUSUM brake detection.** A Kalman filter on $[v, a]$ fuses GPS speed with the accelerometer projected on the learned forward axis. A CUSUM integrates "speed lost faster than normal braking":

$$g_k = \max\big(0,\; g_{k-1} + (-\hat a_k - \kappa)\,\Delta t\big), \qquad \text{alarm if } g_k > h \text{ and } \hat v \ge 8 \text{ m/s}$$

**Log-odds fusion** (server). The confidence of a hazard combines reports with weights per kind (stopped 1.5, hard brake 1.0, slowdown 0.6, fog tap 0.3), a reliability per source, and an exponential decay ($\tau = 180$ s); it is confirmed above $p = 0.8$:

$$L(t) = \sum_i w_i\, r_i\, e^{-(t - t_i)/\tau}, \qquad p = \sigma(L)$$

**IDM fog simulation.** The Intelligent Driver Model, $\dot v = a\big[1 - (v/v_0)^\delta - (s^*/s)^2\big]$ with $s^* = s_0 + vT + v\Delta v/(2\sqrt{ab})$, made able to crash by three things: a leader is seen only inside the visibility, reaction delays are lognormal, and braking is capped on a wet road. Equipped vehicles hear the warning after a sampled latency and act on it 85 % of the time.

**Parameter registry.** All 215 constants live in one typed registry ([`packages/core/src/params`](packages/core/src/params)), each with a unit, a valid range and its provenance. Honestly: **190 of 215 are our engineering choices** (each with a written reason), **the other 25 cite literature, regulations or physics**, and **none is calibrated from field data yet**. Browse them on `/lab`, **Parameters & Sources**. Calibration notes and sanity checks: [`packages/core/src/sim/CALIBRATION.md`](packages/core/src/sim/CALIBRATION.md).

## Simulated results: Monte Carlo on AWS

**16,800 simulated runs** on a Step Functions Distributed Map: 7 adoption levels × 4 visibilities (30, 40, 50, 100 m) × 3 traffic densities × 200 seeds, the same seeds at every adoption level, 95 % bootstrap confidence intervals. A three-lane road, 6 km, a truck stops in the fog. Raw result: [`aws-monte-carlo.json`](apps/web/src/features/lab/data/aws-monte-carlo.json).

![Fog Lab, Monte Carlo tab: collisions per run fall as more vehicles run Kavach, for four visibilities](docs/images/monte-carlo.jpg)

At 30 m visibility and 20 vehicles per km per lane:

| Vehicles running Kavach | Collisions per run | Longest chain (vehicles) |
|---|---|---|
| 0 % | 17.4 | 9.3 |
| 30 % | 6.9 | 5.1 |
| 100 % | 1.46 | 2.1 |

- **At 30 m visibility, collisions per run fall from 17.4 to 1.46 (−91.6 %, 95 % CI −92.4 % to −90.7 %)** when every vehicle runs Kavach.
- At visibility of 50 m or less, the reduction at full adoption is **about −85 % to −93 %** across the traffic densities. The one exception is 50 m in dense traffic, where there are few collisions to begin with (0.165 per run) and the cut is −61 %.
- At 100 m visibility (a quarter of the runs) there are almost no collisions (0 to 0.035 per run), the same with and without Kavach: the model does not invent crashes in light fog.

**What this rests on.** Drivers without Kavach drive at 1.6 times the sight-distance safe speed (field studies show drivers do not slow enough in fog; see the parameter notes), half of them close up to keep the car ahead in sight, a warned driver acts on the warning 85 % of the time, and the warning arrives after an assumed lognormal latency with a median of 0.6 s. These are **simulated results**, not proof of real-world crash reduction; they show the mechanism and its sensitivity, and are labelled SIMULATED in the app.

## Measured latency

| Measurement | Result |
|---|---|
| Scripted test clients against the deployed stack, 20 Dec ([`tools/rehearsal/e2e.ts`](tools/rehearsal/e2e.ts): anonymous guests, one stops, one follows, one on the opposite side) | fast path median **≈ 120 ms**, p95 **0.2 to 0.7 s** across runs; confirm path **0.25 to 0.45 s**; the opposite-side client receives nothing |
| Real road, 20 Dec (stop detected on one phone → warning on the other) | **≈ 0.23 s** (±0.13 s) |

End to end, a driver hears the warning **about a second after a hard brake** ahead (detection plus about 0.2 s delivery). A plain standstill, with no hard brake, takes about 4 s to confirm, so that a car slowing in traffic is not mistaken for a stop.

## Screens

| | |
|---|---|
| ![Explainer film: a pile-up in dense fog](docs/images/film.jpg) | **Explainer film** (home page, section 02). 45 seconds, narrated: the fog pile-up, then the same fog with Kavach and how the warning travels through AWS. Clean 16:9 frame: [`/?cinema=1`](https://main.d25ilx3ub7036y.amplifyapp.com/?cinema=1). |
| ![Fog Lab: the same fog side by side, 14 collisions without Kavach, 2 with](docs/images/fog-lab.jpg) | **Fog Lab** ([`/lab`](https://main.d25ilx3ub7036y.amplifyapp.com/lab)). The same fog and the same random seed, without and with Kavach, side by side; sliders for fog, speed, traffic, adoption and warning delay. |
| ![Control Room: the Ghost Fleet on the Yamuna Expressway, queue and warning wave](docs/images/control-room.jpg) | **Control Room** ([`/control`](https://main.d25ilx3ub7036y.amplifyapp.com/control)). The Ghost Fleet on the Yamuna Expressway: a stopped queue (red) and the warned vehicles behind it (amber), KPIs, and the incident feed. The officer's zone name is blurred in this picture for privacy. |
| ![Drive screen on a phone: Ready for the fog, speed, safe speed, Start journey](docs/images/drive-phone.jpg) | **Drive** ([`/drive`](https://main.d25ilx3ub7036y.amplifyapp.com/drive), on a phone). One big Start button, speed and fog safe speed, road chooser, Hindi or English, night palette after sunset, "Where to?" navigation and a "Why this alert?" sheet that shows the formula and inputs. |

Everything simulated in the app carries a SIMULATED or DEMO badge. Accessibility basics: keyboard navigation, reduced-motion support, labelled controls, and fallbacks when WebGL is unavailable.

## Privacy and security

- **No driver accounts.** No names, phone numbers or sign-up. Drivers are anonymous Cognito guests; the trip id is random and is new for every journey and every new road. Only operators sign in.
- **What a journey sends.** While a journey runs on a covered road, the phone publishes its position on the road and its speed about once a second under that random trip id (kept in the data lake for 14 days), plus a report when it stops or brakes hard. There is no trip history on the phone and no recording is uploaded; a full flight recorder exists only in a hidden test mode.
- **Everything expires.** DynamoDB TTL: traffic flow 2 minutes, hazards and reports 24 hours, fog 6 hours, incidents and simulation runs 7 days. S3: data lake 14 days, test-drive recordings 30 days.
- **The server does not trust the message.** IoT rules stamp the broker's own client id and time; reports are validated with zod schemas, rate-limited per client, and rejected if too old or from the future.
- **Known limit, by design for the demo:** anyone can obtain a guest identity, so a guest could forge a report, and on the fast path phones behind would hear it. Fusion does not confirm a hazard from a single report, reports are rate-limited per client, and guests are limited by IAM to the app's topics, but a production system would need device attestation.

## Honest limits

- A **driver aid**, not a certified safety system. A warning can be late, wrong or missed.
- **Alerts do not cross junctions.** A phone is warned about stops on the same street and in the same direction, not around a corner.
- A **lone, unconfirmed stop** is forgotten by phones after 3 minutes.
- **It needs mobile data.** The fast path, the hazards and the fog estimate all come over the network; the phone must stay on screen (a web app cannot track in the background).
- **The fog estimate is approximate:** airport METAR observations interpolated across the region plus a weather model, refined by driver taps. It is biased high (too clear) in patchy fog.
- **A handful of mapped roads** (the Yamuna Expressway and the test roads, from OpenStreetMap). Other roads are not covered yet.
- **Value grows with adoption.** A queue is reported only if a vehicle running the app is in it.
- **Small field evidence.** Two vehicles on one city street. The crash-reduction numbers are simulated.

## Cost

Everything is serverless and pay-per-use. The only always-on resource is the **one provisioned Kinesis shard** (billed per shard-hour, roughly $11 to $15 a month at list price); IoT Core, Lambda, DynamoDB on-demand, Step Functions, Location, Polly (once, at build time) and Amplify Hosting cost nothing when idle. An AWS Budgets alert watches the monthly spend. `cdk destroy --all` removes everything.

## Run it yourself

Needs Node.js 22 or newer.

```bash
npm ci
npm run typecheck
npm test                       # all workspaces
npm run dev -w @kk/web         # http://localhost:5173
```

Tests (Vitest, `npm test`, 20 Dec 2026): **754** in total: `packages/core` 229 (unit and property tests of the maths), `apps/web` 340, `services` 110, `infra` 62 (CDK assertion tests), `tools` 13. All pass; on a busy machine two long simulation tests can exceed Vitest's 5-second default timeout, and pass when re-run on their own. Browser flows: `npm run e2e -w @kk/web` (Playwright).

The web app reads `apps/web/public/config.json` (endpoints; never committed; `config.example.json` shows the shape). Without it, the home page, the Fog Lab and the Monte Carlo tab (recomputed in the browser, labelled) still work.

**Deploy your own copy.** You need an AWS account, credentials for it, and a CDK bootstrap in `ap-south-1`. Set your account id in `infra/cdk.json` (`kk:account`), your site origin in `kk:mapReferers`, and optionally an inbox in `kk:alertEmails`.

```bash
cd infra
npx cdk bootstrap
npx cdk deploy --all              # KkWeb, KkData, KkRealtime, KkMaps, KkWorkflows, KkPipeline, KkIncidents, KkApi
cd ..
npx tsx tools/web-config/build.ts # stack outputs -> apps/web/public/config.json
npm run build -w @kk/web
npx tsx tools/deploy-web/deploy.ts # zip upload to Amplify Hosting
npx tsx tools/rehearsal/e2e.ts     # latency and isolation test against your stack
npx tsx tools/voice/build.ts       # optional: regenerate the Polly voice clips
cd infra && npx cdk destroy --all  # tear everything down
```

## Repository layout

| Path | What it is |
|---|---|
| [`apps/web`](apps/web) | React 19 + Vite PWA: home page, Drive, Control Room, Fog Lab, explainer film |
| [`packages/core`](packages/core) | Shared TypeScript library: protocol (zod), geo and map matching, detection, alert physics, fusion, flow, fog, IDM simulator, parameter registry. The same code runs on the phone, in Lambda and in the simulator. |
| [`services`](services) | Lambda handlers: fusion, flow, fog, API, incidents, Ghost Fleet, Monte Carlo |
| [`infra`](infra) | AWS CDK app (8 stacks) with assertion tests and cdk-nag |
| [`tools`](tools) | `corridor` (OpenStreetMap to road JSON), `voice` (Polly clips), `web-config`, `deploy-web`, `rehearsal` (latency test), `replay`, `smoke` |
| [`data/corridors`](data/corridors) | Road geometry (ODbL) |
| [`tests/e2e/playwright`](tests/e2e/playwright) | Browser tests |
| [`docs`](docs) | [Judging guide](docs/judging-guide.md) and screenshots |

## Built with and credits

**Open-source tools:** TypeScript, React 19, Vite, Tailwind CSS, MapLibre GL, deck.gl, three.js with react-three-fiber and drei, mqtt.js, zod, zustand, Recharts, Motion, Vitest, fast-check, Playwright, AWS SDK for JavaScript v3, AWS CDK, cdk-nag, Powertools for AWS Lambda, esbuild.

- Road geometry and map data: **© OpenStreetMap contributors**, ODbL 1.0 ([`data/corridors/LICENSE-ODbL`](data/corridors/LICENSE-ODbL)).
- 3D vehicle models: **Car Kit by Kenney**, CC0.
- Film sky: **Kloofendal Misty Morning (Pure Sky)** HDRI by Greg Zaal, [Poly Haven](https://polyhaven.com/a/kloofendal_misty_morning_puresky), CC0. Road surface: **Asphalt 02** by Rob Tuytel, [Poly Haven](https://polyhaven.com/a/asphalt_02), CC0.
- Film sound: narration by Amazon Polly; ambience and effects synthesised with ffmpeg by [`apps/web/scripts/build-film-audio.ts`](apps/web/scripts/build-film-audio.ts). No third-party recordings.
- Fonts: Archivo, JetBrains Mono, Noto Sans Devanagari (SIL Open Font License), via Fontsource.
- Fog data: METAR from aviationweather.gov; weather model from Open-Meteo.
- Sources for the numbers: MoRTH *Road Accidents in India 2022*; news reports of the 16 Dec 2025 Yamuna Expressway pile-up; draft AIS-230; Green (2000), *Transportation Human Factors* 2(3); Newson and Krumm (2009); Treiber, Hennecke and Helbing (2000) for the IDM; the rest in the parameter registry.

**AI disclosure.** Built by Anurag Raj with Claude Code as a coding assistant: Claude helped me to write the code under the my direction, design decisions and all field testing were done by me(a huge thanks to my father and sister who helped me in ground testing).

**Licence:** [MIT](LICENSE) for the code; ODbL for the road data.
