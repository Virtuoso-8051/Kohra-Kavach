/**
 * Builds the offline voice library with Amazon Polly (Kajal, neural, ap-south-1). Clip ids and texts
 * come from apps/web/src/lib/audio/voiceLibrary.ts (the single source of truth). Writes
 *   apps/web/public/voice/{hi,en}/<id>.mp3 + apps/web/public/voice/{hi,en}/manifest.json
 *   AWS_PROFILE=andaaz npx tsx tools/voice/build.ts [--force]
 * Unchanged clips are skipped (same text, file present). Manifest shape (read by AudioQueue):
 *   { v: 1, lang, voice, engine, region, sampleRate, generatedAt, clips: [{ id, text, durationMs, bytes, drc }] }
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { REGION, REPO_ROOT, adminCredentials } from '../web-config/aws.js';
import { mp3Info } from './mp3.js';
import { VOICE_TEXT } from '../../apps/web/src/lib/audio/voiceLibrary.js';

const { values } = parseArgs({ options: { force: { type: 'boolean', default: false } } });
const OUT = path.join(REPO_ROOT, 'apps/web/public/voice');
const LANGS = { hi: 'hi-IN', en: 'en-IN' } as const;
type Lang = keyof typeof LANGS;
const VOICE = 'Kajal';
const SAMPLE_RATE = '24000';

interface Clip { id: string; text: string; durationMs: number; bytes: number; drc: boolean }
interface Manifest { v: 1; lang: Lang; voice: string; engine: string; region: string; sampleRate: number; generatedAt: string; clips: Clip[] }

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function synth(polly: PollyClient, text: string, lang: Lang): Promise<{ audio: Uint8Array; drc: boolean }> {
  const base = { Engine: 'neural', VoiceId: VOICE, LanguageCode: LANGS[lang], OutputFormat: 'mp3', SampleRate: SAMPLE_RATE } as const;
  try {
    // Dynamic range compression: louder, clearer playback over road noise (supported by neural voices).
    const res = await polly.send(new SynthesizeSpeechCommand({ ...base, TextType: 'ssml', Text: `<speak><amazon:effect name="drc">${escapeXml(text)}</amazon:effect></speak>` }));
    return { audio: await res.AudioStream!.transformToByteArray(), drc: true };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (!/Ssml|Validation/i.test(name)) throw err;
    const res = await polly.send(new SynthesizeSpeechCommand({ ...base, TextType: 'text', Text: text }));
    return { audio: await res.AudioStream!.transformToByteArray(), drc: false };
  }
}

async function main(): Promise<void> {
  const polly = new PollyClient({ region: REGION, credentials: adminCredentials(), maxAttempts: 5 });
  let made = 0;
  for (const lang of Object.keys(LANGS) as Lang[]) {
    await mkdir(path.join(OUT, lang), { recursive: true });
    const manifestPath = path.join(OUT, lang, 'manifest.json');
    const previous: Manifest | undefined = existsSync(manifestPath) ? (JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest) : undefined;
    const oldById = new Map((previous?.clips ?? []).map((c) => [c.id, c]));
    const manifest: Manifest = { v: 1, lang, voice: VOICE, engine: 'neural', region: REGION, sampleRate: Number(SAMPLE_RATE), generatedAt: new Date().toISOString(), clips: [] };
    for (const [id, texts] of Object.entries(VOICE_TEXT)) {
      const text = texts[lang];
      const file = path.join(OUT, lang, `${id}.mp3`);
      const old = oldById.get(id);
      if (!values.force && old?.text === text && existsSync(file)) {
        manifest.clips.push(old);
        continue;
      }
      const { audio, drc } = await synth(polly, text, lang);
      await writeFile(file, audio);
      const clip: Clip = { id, text, durationMs: mp3Info(audio).durationMs, bytes: audio.byteLength, drc };
      manifest.clips.push(clip);
      made++;
      console.log(`${lang}/${id}.mp3  ${clip.durationMs} ms`);
    }
    // Remove clips no longer in the library (stale ids from earlier naming).
    const keep = new Set(Object.keys(VOICE_TEXT).map((id) => `${id}.mp3`));
    for (const f of await readdir(path.join(OUT, lang))) if (f.endsWith('.mp3') && !keep.has(f)) await rm(path.join(OUT, lang, f));
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  await rm(path.join(OUT, 'manifest.json'), { force: true });
  console.log(`${made} clips synthesised, per-language manifests in ${OUT}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
