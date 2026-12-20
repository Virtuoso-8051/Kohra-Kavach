# Judging guide: Kohra Kavach in 90 seconds

*Invisible brake lights for India's fog highways.* When a vehicle stops in fog, the phones behind it on the same road and in the same direction warn their drivers by voice, in Hindi or English, with the distance. After a hard brake ahead the warning comes about a second later; a plain standstill takes about 4 s to confirm; delivery between phones takes about 0.2 s. No new hardware.

**Live app (no sign-in):** https://main.d25ilx3ub7036y.amplifyapp.com
**Repository:** https://github.com/Virtuoso-8051/Kohra-Kavach
**Demo video:** https://youtu.be/VIDEO_ID_TBD

## The 90-second tour

| Time | Do this | You will see |
|---|---|---|
| 0:00 | Open the [home page](https://main.d25ilx3ub7036y.amplifyapp.com/#story) and scroll to section 02; the film starts by itself | A 45-second narrated 3D film: dense fog, a truck stops, a pile-up forms, then the same fog with Kavach and how the warning travels through AWS. |
| 0:45 | Scroll to section 03, press **Play the flow** | The live architecture board: one sudden stop followed through the nineteen AWS services. |
| 1:00 | Open [`/control`](https://main.d25ilx3ub7036y.amplifyapp.com/control), choose **Yamuna Expressway**, press **Run Ghost Fleet** | 300 virtual vehicles on the real Yamuna Expressway. They publish through AWS IoT Core; a truck stops; the queue and the warning wave appear on the map, and an incident opens. |
| 1:15 | Open [`/lab`](https://main.d25ilx3ub7036y.amplifyapp.com/lab), press **Play**, then the **Monte Carlo** tab | The same fog and the same random seed side by side, without and with Kavach; then the result of 16,800 simulated runs on AWS Step Functions, with confidence intervals. |
| 1:30 | Open [`/drive`](https://main.d25ilx3ub7036y.amplifyapp.com/drive) on a phone | The driver's screen: speed, safe speed for the fog, road chooser, Hindi or English, voice alerts. |

Everything simulated carries a SIMULATED or DEMO badge.

## Criterion by criterion

### 1. Idea and impact (who is it for, why this season)

- **Who:** drivers on India's fog-bound roads from December to February, the fleets (buses, trucks) and the highway and district officers who answer for them.
- **Why now:** 14,583 deaths in road crashes in fog or mist in 2022 (MoRTH). At least 13 dead in the Yamuna Expressway pile-up near Mathura on 16 Dec 2025. The draft AIS-230 vehicle-to-vehicle standard is proposed only for new vehicles from October 2028, with no date for vehicles already on the road; Kohra Kavach reaches them today, on the phone the driver already has.
- **What is new:** a phone-to-phone warning that is scoped to the same road and direction, a queue-tail tracker that warns about a moving pile-up rather than a point, and a fog safe speed that helps the very first user, before anyone else runs the app (it needs only the fog estimate from the network).
- **Honest claim:** we try to stop the chain (the 3rd to the 30th vehicle), not the first bump. Simulated: at 30 m visibility, full adoption cuts collisions per run from 17.4 to 1.46 (−91.6 %).
- **Evidence:** home page `/` (sourced numbers, honest limits); [README](../README.md#the-problem).

### 2. Built on AWS

All infrastructure is code (AWS CDK, 8 stacks, ap-south-1); `cdk destroy` removes it. Nineteen services, each with a real job ([table in the README](../README.md#the-aws-services-and-their-jobs)).

| Service | Where to see it |
|---|---|
| AWS IoT Core (MQTT 5 over WebSockets, retained messages, 8 rules) | [`realtime-stack.ts`](../infra/lib/stacks/realtime-stack.ts), [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts); live in `/drive` and `/control` |
| Amazon Cognito (identity pool for anonymous guests, user pool for operators) | [`realtime-stack.ts`](../infra/lib/stacks/realtime-stack.ts), [`incidents-stack.ts`](../infra/lib/stacks/incidents-stack.ts) |
| AWS Lambda, Node.js 22 on arm64 (20 functions) | [`services/src`](../services/src), [`kk-function.ts`](../infra/lib/kk-function.ts) |
| Amazon DynamoDB (7 tables with TTL) | [`data-stack.ts`](../infra/lib/stacks/data-stack.ts) |
| Kinesis Data Streams, Data Firehose, S3 data lake | [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts) |
| AWS Step Functions (incident workflow, Distributed Map Monte Carlo, Ghost Fleet) | [`incidents-stack.ts`](../infra/lib/stacks/incidents-stack.ts), [`workflows-stack.ts`](../infra/lib/stacks/workflows-stack.ts); press Run Ghost Fleet or open the Monte Carlo tab |
| Amazon EventBridge (Scheduler, `kavach-events` bus) and Amazon SNS (incident emails) | [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts), [`incidents-stack.ts`](../infra/lib/stacks/incidents-stack.ts) |
| Amazon API Gateway (HTTP API, JWT authorizer for acknowledge) | [`api-stack.ts`](../infra/lib/stacks/api-stack.ts) |
| Amazon Location Service (maps, places, routes; referrer-restricted key) | [`maps-stack.ts`](../infra/lib/stacks/maps-stack.ts); the maps in `/control`, "Where to?" in `/drive` |
| Amazon Polly (Hindi and English voice, generated once) | [`tools/voice/build.ts`](../tools/voice/build.ts); clips in `apps/web/public/voice` |
| AWS Amplify Hosting | [`web-stack.ts`](../infra/lib/stacks/web-stack.ts) |
| Amazon CloudWatch, AWS X-Ray, Powertools | latency metrics from an IoT rule in [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts); tracing in [`kk-function.ts`](../infra/lib/kk-function.ts) |

Infrastructure tests: `npm test -w @kk/infra` (CDK assertions; cdk-nag runs on synth).

### 3. Design and usability

- One link, no install, no sign-in for drivers. Works on a phone and a laptop (installable PWA).
- **Drive** is glanceable and voice-first: one big Start button, large speed and safe-speed readouts, Hindi and English, an automatic night palette, a pre-drive check, and a "Why this alert?" sheet that shows the formula and inputs.
- **Control Room** is an operations wall: a map of the road with live vehicles, the queue and the warning wave, KPIs, the incident feed, and operator sign-in to acknowledge.
- **Fog Lab** runs the same fog twice, side by side, with one Play button for newcomers and sliders for experts.
- Accessibility basics: keyboard navigation, reduced-motion support, labelled controls, fallbacks when WebGL is unavailable.
- **Evidence:** `/`, `/drive`, `/control`, `/lab`; screenshots in the [README](../README.md#screens); browser tests in [`tests/e2e/playwright`](../tests/e2e/playwright).

### 4. Execution (does it work?)

- **Deployed and running** on AWS at the live link. The maths in `packages/core` is shared by the phone, the Lambdas and the simulator.
- **Real road test, 20 Dec 2026:** a motorbike stopped on a city street and a car followed with a second phone. The car was warned at 284 m (about 42 km/h), heard "150 metres" at 149 m and "Brake now" at 76 m; in a second run 262 m and 69 m. Stop detected on one phone to warning on the other: about 0.23 s (±0.13 s), from both phones' logs on clocks synchronised to AWS. A phone on the opposite side was not warned. The failed tests of 18 and 19 Dec, and what each one changed, are in the [README](../README.md#tested-on-a-real-road-20-december-2026). The recordings contain the owner's real location and are kept private.
- **Measured latency** against the deployed stack ([`tools/rehearsal/e2e.ts`](../tools/rehearsal/e2e.ts), scripted anonymous guest clients, 20 Dec): fast path median about 120 ms, p95 0.2 to 0.7 s; confirm path 0.25 to 0.45 s; the opposite-side client receives nothing.
- **16,800 simulated runs** on AWS Step Functions; raw result in [`aws-monte-carlo.json`](../apps/web/src/features/lab/data/aws-monte-carlo.json); assumptions and sanity checks in [`CALIBRATION.md`](../packages/core/src/sim/CALIBRATION.md). Simulated, not proven on roads.
- **Tested:** 754 automated tests (`npm test`): unit and property tests for the maths (safe speed, stopping distance, time to tail, IDM, CUSUM, HMM matching, fusion), service tests, CDK assertion tests, web tests; plus Playwright flows.
- **Parameters in the open:** all 215 constants are in a typed registry with unit, range and provenance, browsable on `/lab`, **Parameters & Sources**. 190 of 215 are our engineering choices (each with a written reason); the other 25 cite literature, regulations or physics; none is field-calibrated yet.
- **Honest limits** are published (README and home page).

### 5. Demo video

https://youtu.be/VIDEO_ID_TBD (3 minutes or less, public, no sign-in). It opens with the fog pile-up, shows footage of the real road test, the Control Room and the incident emails, and then the AWS architecture.

## Where to look if you only have a minute

1. Home page, section 02: the 45-second film; section 03: the live architecture board.
2. `/control`, **Run Ghost Fleet** on the Yamuna Expressway.
3. The [README](../README.md): the real road test, the architecture, the maths, the simulated results and the honest limits.
