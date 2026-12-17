# Kohra Kavach

**Invisible brake lights for India's fog highways.**

When a vehicle stops suddenly in fog, every Kohra Kavach phone behind it on the same carriageway hears a warning in Hindi or English within about a second, and every driver sees a physics-based safe speed for the fog they are in.

> 🚧 Being built during WeMakeDevs **Winter Hacks** (17–20 Dec 2026). Full documentation, architecture and demo will land here before submission.

## Repository layout

| Path | What it is |
|---|---|
| `packages/core` | Shared TypeScript library: message contracts, road geometry, brake detection, alert physics, hazard fusion, traffic simulation |
| `apps/web` | Progressive web app: Drive mode, Control Room, Fog Lab |
| `services` | AWS Lambda handlers |
| `infra` | AWS CDK infrastructure |
| `tools` | Data builders (road corridors from OpenStreetMap, voice library) |
| `data` | Generated corridor geometry |

## License

MIT for the code. Road geometry derived from OpenStreetMap © OpenStreetMap contributors, ODbL.
