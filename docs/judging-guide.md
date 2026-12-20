# Judging guide: Kohra Kavach in 90 seconds

*Invisible brake lights for India's fog highways.* When a vehicle stops in fog, every phone behind it on the same carriageway hears a Hindi or English warning in about a second. No new hardware.

**Live app (no sign-in):** https://main.d25ilx3ub7036y.amplifyapp.com
**Repository:** https://github.com/Virtuoso-8051/Kohra-Kavach
**Demo video:** linked in the submission form (YouTube, 3 minutes or less)

## The 90-second tour

| Time | Do this | You will see |
|---|---|---|
| 0:00 | Open the [home page](https://main.d25ilx3ub7036y.amplifyapp.com/#story) and scroll to section 02; the film starts by itself | A 45-second narrated 3D film: dense fog, a truck stops, a pile-up forms, then the same fog with Kavach and how the warning travels through AWS. |
| 0:50 | Open [`/control`](https://main.d25ilx3ub7036y.amplifyapp.com/control) and press **Run Ghost Fleet** | 300 simulated vehicles on the real Yamuna Expressway. They publish through AWS IoT Core; a truck stops; the warning wave travels back along a satellite map. |
| 1:15 | Open [`/lab`](https://main.d25ilx3ub7036y.amplifyapp.com/lab), press **Play**, then the **Monte Carlo** tab | The same fog and the same random seed side by side, without and with Kavach; then the result of 16,800 simulated runs on AWS Step Functions, with confidence intervals. |
| 1:30 | Open [`/drive`](https://main.d25ilx3ub7036y.amplifyapp.com/drive) on a phone | The driver's screen: speed, safe speed for the fog, the hazard-ahead bar, voice alerts. |

Everything simulated carries a SIMULATED or DEMO badge.

## Criterion by criterion

### 1. Idea and impact (who is it for, why this season)

- **Who:** drivers on India's fog-bound highways in December to February, and the fleets (buses, trucks) and highway operators who answer for them.
- **Why now:** 14,583 deaths in fog or mist in 2022 (MoRTH). 13 dead in the Yamuna Expressway pile-up near Mathura on 16 Dec 2025. The draft AIS-230 vehicle-to-vehicle standard would cover only new vehicles from October 2028; Kohra Kavach reaches the vehicles already on the road, today.
- **What is new:** a fog-specific safe speed that works with no network, and a queue-tail tracker that warns for a moving pile-up, not just a point.
- **Honest claim:** we stop the chain (the 3rd to 30th vehicle), not the first bump. Simulated: at 30 m visibility, full adoption cuts collisions from 17.4 to 1.46 per run (-92%).
- **Evidence:** landing page `/` (sourced numbers, honest-limits section); [README](../README.md#the-problem).

### 2. Built on AWS

All infrastructure is code (AWS CDK, 8 stacks, ap-south-1); `cdk destroy` removes it.

| Service | Where to see it |
|---|---|
| AWS IoT Core (MQTT 5 over WSS, retained messages, rules) | [`infra/lib/stacks/realtime-stack.ts`](../infra/lib/stacks/realtime-stack.ts), [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts); live in `/drive` and `/control` |
| Amazon Cognito Identity Pool (anonymous guests) | [`realtime-stack.ts`](../infra/lib/stacks/realtime-stack.ts) |
| AWS Lambda (fusion, flow, fog, API, Ghost Fleet, simulation) | [`services/src`](../services/src) |
| Amazon DynamoDB (state with TTL) | [`data-stack.ts`](../infra/lib/stacks/data-stack.ts) |
| Kinesis Data Streams, Data Firehose, S3 data lake | [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts) |
| AWS Step Functions (Distributed Map Monte Carlo, Ghost Fleet scenario) | [`workflows-stack.ts`](../infra/lib/stacks/workflows-stack.ts); press Run Ghost Fleet or open the Monte Carlo tab |
| Amazon EventBridge (Scheduler, `kavach-events` bus) | [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts) |
| Amazon API Gateway (HTTP API) | [`api-stack.ts`](../infra/lib/stacks/api-stack.ts) |
| Amazon Location Service (maps, places, routes) | [`maps-stack.ts`](../infra/lib/stacks/maps-stack.ts); the satellite map in `/control`, "Where to?" in `/drive` |
| Amazon Polly (Hindi and English voice) | [`tools/voice/build.ts`](../tools/voice/build.ts); clips in `apps/web/public/voice` |
| AWS Amplify Hosting | [`web-stack.ts`](../infra/lib/stacks/web-stack.ts) |
| Amazon CloudWatch and X-Ray | latency metrics from IoT Rules in [`pipeline-stack.ts`](../infra/lib/stacks/pipeline-stack.ts) |

Each service has a real job (see the table in the [README](../README.md#aws-services-and-what-each-one-does)). The video shows the AWS console for IoT Core, Step Functions and CloudWatch. Infrastructure tests: `npm test -w @kk/infra`; cdk-nag checks run on synth.

### 3. Design and usability

- One link, no install, no sign-in. Works on a phone and a laptop (PWA, installable).
- **Drive** is glanceable and voice-first: one big Start button, large speed and safe-speed readouts, Hindi and English toggle, automatic night palette, and a "Why this alert?" sheet that shows the formula and inputs.
- **Control Room** is an ops wall: tilted satellite map, clickable 3D vehicles, a legend, and a plain-language panel.
- **Fog Lab** runs the same fog twice, side by side, with one Play button for newcomers and sliders for experts.
- Accessibility basics: keyboard navigation, reduced-motion support, labelled controls, 3D fallbacks when WebGL is unavailable.
- **Evidence:** `/`, `/drive`, `/control`, `/lab`; browser tests in [`tests/e2e/playwright`](../tests/e2e/playwright).

### 4. Execution (does it work?)

- **Deployed and running** on the AWS account in the live link. The same code runs everywhere: the math in `packages/core` is shared by the phone, the Lambdas and the simulator.
- **Measured latency** against the deployed stack ([`tools/rehearsal/e2e.ts`](../tools/rehearsal/e2e.ts), three anonymous guest clients): fast path p50 about 190 ms, p95 about 240 ms; confirm path p95 about 350 ms. Opposite-carriageway client receives nothing.
- **Real road test:** a car and a motorbike with two phones, on a divided highway and residential streets in an Indian city. The recordings are kept as fixtures and replayed in the test suite ([`apps/web/test/fieldReplay.test.ts`](../apps/web/test/fieldReplay.test.ts)).
- **16,800 simulated crashes** on AWS Step Functions; raw result in [`aws-monte-carlo.json`](../apps/web/src/features/lab/data/aws-monte-carlo.json); calibration and sanity checks in [`CALIBRATION.md`](../packages/core/src/sim/CALIBRATION.md).
- **Tested:** unit and property tests for the math (safe speed, stopping distance, time-to-tail, IDM, CUSUM, HMM matching, fusion), service tests, CDK assertion tests, Playwright flows. Run `npm test`.
- **No magic numbers:** every constant is in a typed registry with its source, browsable on `/lab`, **Parameters & Sources**.
- **Honest limits** are published (README and landing page).

### 5. Demo video

3 minutes or less, public on YouTube, no sign-in needed. It leads with the fog pile-up and the same seed with Kavach, shows our real road footage (the phone behind a stopping vehicle says "Brake now"), the Control Room with the Ghost Fleet, the AWS console (IoT Core, Step Functions, CloudWatch), the architecture and the 16,800-run result. The video is scripted and reproducible: Playwright drives the live app and the voiceover is generated.

## Where to look if you only have a minute

1. Home page, section 02: the 45-second film.
2. `/control`, **Run Ghost Fleet**.
3. [`docs/judging-guide.md`](judging-guide.md) (this page) and the [README](../README.md) for the architecture diagram, the maths and the honest limits.
