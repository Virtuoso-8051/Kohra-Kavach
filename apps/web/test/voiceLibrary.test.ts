import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALERT_PARAMS } from '@kk/core/alert';
import { parseVoiceManifest } from '../src/lib/audio/AudioQueue';
import { VOICE_CLIP, VOICE_TEXT, distanceClipId } from '../src/lib/audio/voiceLibrary';
import type { Lang } from '../src/lib/i18n';

const VOICE_DIR = join(__dirname, '..', 'public', 'voice');
const marks = [
  ALERT_PARAMS.countdownFirstM.value,
  ALERT_PARAMS.countdownSecondM.value,
  ALERT_PARAMS.countdownThirdM.value,
];
const required = [...Object.values(VOICE_CLIP), ...marks.map(distanceClipId), ...Object.keys(VOICE_TEXT)];

describe.each(['hi', 'en'] as Lang[])('voice manifest (%s)', (lang) => {
  const raw = JSON.parse(readFileSync(join(VOICE_DIR, lang, 'manifest.json'), 'utf8')) as unknown;
  const manifest = parseVoiceManifest(raw, lang);

  it('parses in the shape AudioQueue expects', () => {
    expect(manifest).not.toBeNull();
    expect(manifest!.clips.length).toBeGreaterThan(0);
  });

  it('has a clip (manifest entry, mp3 file, duration) for every cue the web app can play', () => {
    const ids = new Set(manifest!.clips.map((c) => c.id));
    const missing = [...new Set(required)].filter((id) => !ids.has(id));
    expect(missing).toEqual([]);
    const entries = (raw as { clips: { id: string; durationMs?: number }[] }).clips;
    for (const c of entries) {
      expect(existsSync(join(VOICE_DIR, lang, `${c.id}.mp3`))).toBe(true);
      expect(c.durationMs).toBeGreaterThan(0);
    }
  });

  it('texts match the library', () => {
    for (const c of manifest!.clips) expect(c.text).toBe(VOICE_TEXT[c.id]?.[lang]);
  });
});
