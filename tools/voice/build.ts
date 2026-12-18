/**
 * Builds the offline voice library with Amazon Polly (Kajal, neural, ap-south-1):
 *   apps/web/public/voice/{hi,en}/<id>.mp3 + apps/web/public/voice/manifest.json
 *   AWS_PROFILE=andaaz npx tsx tools/voice/build.ts [--force]
 * Unchanged clips are skipped (same text, file present). Cost: ~3,000 characters, a few cents.
 * Manifest: { v, voiceId, engine, region, sampleRate, generatedAt,
 *             clips: { hi: { <id>: { text, durationMs, bytes, drc } }, en: {...} } }
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { PollyClient, SynthesizeSpeechCommand } from '@aws-sdk/client-polly';
import { REGION, REPO_ROOT, adminCredentials } from '../web-config/aws.js';
import { mp3Info } from './mp3.js';
import { buildPhrases } from './phrases.js';

const { values } = parseArgs({ options: { force: { type: 'boolean', default: false } } });
const OUT = path.join(REPO_ROOT, 'apps/web/public/voice');
const LANGS = { hi: 'hi-IN', en: 'en-IN' } as const;
type Lang = keyof typeof LANGS;
const VOICE = 'Kajal';
const SAMPLE_RATE = '24000';

interface Clip { text: string; durationMs: number; bytes: number; drc: boolean }
interface Manifest { v: 1; voiceId: string; engine: string; region: string; sampleRate: number; generatedAt: string; clips: Record<Lang, Record<string, Clip>> }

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
  const manifestPath = path.join(OUT, 'manifest.json');
  const previous: Manifest | undefined = existsSync(manifestPath) ? (JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest) : undefined;
  const manifest: Manifest = { v: 1, voiceId: VOICE, engine: 'neural', region: REGION, sampleRate: Number(SAMPLE_RATE), generatedAt: new Date().toISOString(), clips: { hi: {}, en: {} } };
  let made = 0;
  for (const lang of Object.keys(LANGS) as Lang[]) {
    await mkdir(path.join(OUT, lang), { recursive: true });
    for (const phrase of buildPhrases()) {
      const text = phrase[lang];
      const file = path.join(OUT, lang, `${phrase.id}.mp3`);
      const old = previous?.clips[lang]?.[phrase.id];
      if (!values.force && old?.text === text && existsSync(file)) {
        manifest.clips[lang][phrase.id] = old;
        continue;
      }
      const { audio, drc } = await synth(polly, text, lang);
      await writeFile(file, audio);
      manifest.clips[lang][phrase.id] = { text, durationMs: mp3Info(audio).durationMs, bytes: audio.byteLength, drc };
      made++;
      console.log(`${lang}/${phrase.id}.mp3  ${manifest.clips[lang][phrase.id]!.durationMs} ms`);
    }
  }
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${made} clips synthesised, manifest at ${manifestPath}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
