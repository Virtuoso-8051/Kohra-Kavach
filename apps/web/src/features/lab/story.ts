/**
 * "Play the story": a scripted ~40 s run for screen recording at 1080p. It plays simulated time
 * 8 s to 64 s of the default seed at 1.4x: the fog thickens, a truck stops, the left side piles up,
 * the right side is warned and stops. Everything here is a pure function of the playback time.
 */
import { smoothstep, type CameraPreset } from './scene/camera';

export const STORY_START_S = 8;
export const STORY_END_S = 64;
export const STORY_RATE = 1.4;
/** Wall-clock length of the story. */
export const STORY_WALL_S = (STORY_END_S - STORY_START_S) / STORY_RATE;

export interface Caption {
  readonly id: string;
  readonly fromS: number;
  readonly toS: number;
  readonly title: string;
  readonly body: string;
}

export const STORY_CAPTIONS: readonly Caption[] = [
  {
    id: 'fog',
    fromS: STORY_START_S,
    toS: 17,
    title: 'Yamuna Expressway, early morning. Dense fog.',
    body: 'Visibility 30 m. Same seed, same traffic, same drivers on both sides.',
  },
  {
    id: 'truck',
    fromS: 17,
    toS: 26,
    title: 'Ahead, a truck stops dead in its lane.',
    body: 'Its hazard lights are on. Nobody behind can see them yet.',
  },
  {
    id: 'impact',
    fromS: 26,
    toS: 40,
    title: 'Left: the first car sees it too late.',
    body: 'Right: every Kohra Kavach phone behind it hears "slow down, vehicle stopped ahead".',
  },
  {
    id: 'wave',
    fromS: 40,
    toS: 54,
    title: 'Left: the pile-up grows. Right: the warning wave runs upstream.',
    body: 'Drivers slow down before the fog hides the queue.',
  },
  {
    id: 'result',
    fromS: 54,
    toS: STORY_END_S + 1,
    title: 'Same fog. Same seed. Only one thing changed.',
    body: 'Simulated with the open parameters on the Parameters & Sources tab.',
  },
];

export function captionAt(timeS: number): Caption | null {
  return STORY_CAPTIONS.find((c) => timeS >= c.fromS && timeS < c.toS) ?? null;
}

/**
 * Display thinning of the fog during the story: very thin at the start, physically exact (1) once
 * the truck is about to stop. Values above 1 draw the fog that many times thinner.
 */
export function storyFogFactor(timeS: number): number {
  return 1 + 3.2 * (1 - smoothstep((timeS - STORY_START_S) / 11));
}

export interface StoryCamera {
  readonly preset: CameraPreset | 'cinematic';
  /** Progress inside the shot (fly-in 0..1, orbit angle seconds). */
  readonly u: number;
}

export function storyCameraAt(timeS: number): StoryCamera {
  if (timeS < 19) return { preset: 'flyin', u: (timeS - STORY_START_S) / 11 };
  if (timeS < 50) return { preset: 'chase', u: 1 };
  return { preset: 'cinematic', u: timeS - 50 };
}
