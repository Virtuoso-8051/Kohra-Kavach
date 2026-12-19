/**
 * "Play the story": the scripted ~46 s film for the product's opening clip (see film/StoryFilm.tsx).
 * Film time equals playback time, 1 s per second. Everything is SIMULATED and a pure function of time.
 */
import { smoothstep, type CameraPreset } from './scene/camera';

export const STORY_START_S = 0;
export const STORY_END_S = 46;
export const STORY_RATE = 1;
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
    toS: 8,
    title: 'Early morning on the expressway. Dense fog.',
    body: 'Visibility under 150 m. A driver sees nothing further than the tail lights ahead.',
  },
  {
    id: 'truck',
    fromS: 8,
    toS: 11.5,
    title: 'Ahead, a truck stops dead in its lane.',
    body: 'Its hazard lights are on, but nobody behind can see them yet.',
  },
  {
    id: 'v2v',
    fromS: 11.5,
    toS: 20,
    title: 'Kohra Kavach phones warn each other within a second.',
    body: 'The stopped vehicle alerts the cars behind it: "Brake ahead!". No driver has to see the truck.',
  },
  {
    id: 'aerial',
    fromS: 20,
    toS: 37,
    title: 'From above: who is at risk, right now.',
    body: 'Red halo: collision in under 6 s. Amber: 6 to 12 s. Green: more than 12 s.',
  },
  {
    id: 'compare',
    fromS: 37,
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
