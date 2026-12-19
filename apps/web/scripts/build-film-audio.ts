/**
 * Builds the sound track of the home-page explainer film, one file per language:
 *
 *   narration  Amazon Polly (voice Kajal, neural), one clip per subtitle, placed on its cue
 *   phone      the app's own alert clips (public/voice/<lang>/stopped_ahead + dist_300)
 *   effects    synthesised here with ffmpeg: road and fog bed, tyre skid and impacts in the pile-up,
 *              soft blips for detect and publish, pings as the warning fans out, a clear alert
 *              chime, a whoosh for the SNS email, a ding for the acknowledgement, a quiet pad
 *
 * Every time comes from src/features/film/timeline.ts and the film simulation, so the sound stays
 * locked to the picture. Run again whenever the timeline or the narration text changes:
 *
 *   npx tsx apps/web/scripts/build-film-audio.ts [--profile <aws profile>] [--region ap-south-1]
 *        [--ffmpeg <path>] [--ffprobe <path>] [--export <folder for the wav masters and clips>]
 *        [--no-polly]      (remix from the clips already in public/film/audio/vo)
 *
 * Output: public/film/audio/film-<lang>.mp3, public/film/audio/vo/<lang>-<cue>.mp3 and
 * public/film/audio/manifest.json (checked against the timeline by the unit tests).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILM_VEHICLES, runFilm } from '../src/features/film/filmSim';
import { NARRATION, type NarrationId } from '../src/features/film/strings';
import {
  CUES,
  CUTS,
  FILM_END_S,
  FX,
  OUTRO_VOICE_S,
  SWAP_S,
  filmTimeOfWithoutSim,
} from '../src/features/film/timeline';

type Lang = 'en' | 'hi';
const LANGS: readonly Lang[] = ['en', 'hi'];
const POLLY_LANG: Record<Lang, string> = { en: 'en-IN', hi: 'hi-IN' };

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'public', 'film', 'audio');
const voDir = join(outDir, 'vo');
const work = join(tmpdir(), 'kk-film-audio');
const ffmpeg = arg('ffmpeg', 'ffmpeg');
const ffprobe = arg('ffprobe', 'ffprobe');
const profile = arg('profile', '');
const region = arg('region', 'ap-south-1');
const exportDir = arg('export', '');
const noPolly = flag('no-polly');
for (const d of [outDir, voDir, work]) mkdirSync(d, { recursive: true });

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} failed:\n${(r.stderr || r.stdout).slice(-1800)}`);
  return r.stdout + r.stderr;
}

/** Integrated loudness of a file in LUFS (EBU R128). */
function loudnessOf(file: string): number {
  const log = run(ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-i',
    file,
    '-af',
    'ebur128',
    '-f',
    'null',
    '-',
  ]);
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(log.slice(log.lastIndexOf('Summary')));
  return m ? Number(m[1]) : -23;
}

/** Speech level of the mix. A static gain per clip, so the voice keeps its natural dynamics. */
const SPEECH_LUFS = -17;
const gainTo = (file: string, target = SPEECH_LUFS): string =>
  `volume=${Math.min(14, target - loudnessOf(file)).toFixed(2)}dB`;

const durationOf = (file: string): number =>
  Number(
    run(ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      file,
    ]).trim(),
  );

/** SSML for a narration line: the product name is said in Hindi, "IoT" is spelt out. */
function ssml(lang: Lang, text: string): string {
  const body =
    lang === 'en'
      ? text
          .replaceAll('Kohra Kavach', '<lang xml:lang="hi-IN">कोहरा कवच</lang>')
          .replaceAll('IoT', 'I o T')
      : text;
  return `<speak>${body}</speak>`;
}

interface VoiceClip {
  id: NarrationId;
  at: number;
  slot: number;
  file: string;
  durS: number;
  tempo: number;
}

const voManifestFile = join(voDir, 'source.json');
const voSource: Record<string, string> = existsSync(voManifestFile)
  ? (JSON.parse(readFileSync(voManifestFile, 'utf8')) as Record<string, string>)
  : {};

const misfits: string[] = [];

/** Narration clip for a cue: synthesised with Polly unless the cached clip has the same text. */
function narration(lang: Lang, id: NarrationId, at: number, slot: number): VoiceClip {
  const text = ssml(lang, NARRATION[id][lang]);
  const key = `${lang}-${id}`;
  const mp3 = join(voDir, `${key}.mp3`);
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  if (!existsSync(mp3) || voSource[key] !== hash) {
    if (noPolly) throw new Error(`${key}: narration changed, run without --no-polly`);
    const ssmlFile = join(work, `${key}.ssml`);
    writeFileSync(ssmlFile, text, 'utf8');
    run(
      'aws',
      [
        'polly',
        'synthesize-speech',
        ...(profile ? ['--profile', profile] : []),
        '--region',
        region,
        '--engine',
        'neural',
        '--voice-id',
        'Kajal',
        '--language-code',
        POLLY_LANG[lang],
        '--output-format',
        'mp3',
        '--sample-rate',
        '24000',
        '--text-type',
        'ssml',
        '--text',
        `file://${ssmlFile}`,
        mp3,
      ],
      { AWS_CLI_FILE_ENCODING: 'UTF-8' },
    );
    voSource[key] = hash;
    writeFileSync(voManifestFile, `${JSON.stringify(voSource, null, 2)}\n`);
  }
  // Trim the silence Polly leaves at both ends, so a clip starts exactly on its cue.
  const wav = join(work, `${key}.wav`);
  const trim =
    'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.02,areverse,' +
    'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05,areverse';
  run(ffmpeg, ['-v', 'error', '-y', '-i', mp3, '-af', trim, '-ar', '48000', '-ac', '1', wav]);
  const durS = durationOf(wav);
  // A line that runs over its subtitle is sped up a little (never more than 12%).
  const tempo = Math.max(1, durS / slot);
  if (tempo > 1.12)
    misfits.push(
      `${key}: ${durS.toFixed(2)} s does not fit ${slot.toFixed(2)} s; shorten the line`,
    );
  return { id, at, slot, file: wav, durS, tempo };
}

/** One input of the mix: a file or a synthesised source, delayed to its film time. */
interface Layer {
  /** ffmpeg input arguments. */
  input: string[];
  /** Filters applied before the delay (no leading/trailing comma). */
  chain: string;
  at: number;
  bus: 'voice' | 'fx' | 'bed';
}

const lavfi = (graph: string): string[] => ['-f', 'lavfi', '-i', graph];
const tone = (expr: string, d: number): string[] => lavfi(`aevalsrc='${expr}':d=${d}:s=48000`);
const noise = (color: string, d: number, seed: number): string[] =>
  lavfi(`anoisesrc=color=${color}:duration=${d}:sample_rate=48000:seed=${seed}`);
const TAU = '2*PI';

function effects(): Layer[] {
  const out: Layer[] = [];
  const fx = (input: string[], chain: string, at: number): void =>
    void out.push({ input, chain, at, bus: 'fx' });

  // Pile-up: a short tyre skid before the first impact, then a thump and a crunch per impact.
  const impacts = runFilm('without')
    .impacts.map((m) => ({ ...m, at: filmTimeOfWithoutSim(m.t) }))
    .filter((m) => m.at > 0 && m.at < SWAP_S - 0.4 && m.dv > 3);
  impacts.forEach((m, k) => {
    const g = Math.min(1, m.dv / 11) * (k === 0 ? 1 : 0.8);
    if (k === 0)
      fx(
        noise('white', 0.6, 11),
        'bandpass=f=1900:width_type=h:w=900,vibrato=f=9:d=0.4,afade=t=in:d=0.08,afade=t=out:st=0.42:d=0.18,volume=0.11',
        m.at - 0.6,
      );
    fx(tone(`sin(${TAU}*(74-46*t)*t)*exp(-8*t)`, 0.7), `volume=${(0.42 * g).toFixed(3)}`, m.at);
    fx(
      noise('white', 0.45, 20 + k),
      `highpass=f=${600 + (k % 3) * 220},lowpass=f=5200,volume='exp(-10*t)':eval=frame,volume=${(0.2 * g).toFixed(3)}`,
      m.at,
    );
  });

  // The fog closes in and opens again: a soft swell of air.
  fx(
    noise('pink', 1.7, 31),
    "highpass=f=260,lowpass=f=2600,volume='pow(sin(PI*t/1.7),2)':eval=frame,volume=0.2",
    FX.whiteout[0],
  );
  // The phone notices the stop: two quick notes.
  fx(
    tone(
      `0.5*sin(${TAU}*1047*t)*exp(-26*t)+0.5*sin(${TAU}*1568*(t-0.11))*exp(-20*(t-0.11))*gte(t,0.11)`,
      0.6,
    ),
    'volume=0.2',
    FX.truckPhone[0] + 0.1,
  );
  // The report goes up to the cloud: a short rising sweep.
  fx(tone(`sin(${TAU}*(520+900*t)*t)*exp(-6*t)`, 0.5), 'volume=0.12', FX.uplink[0]);
  // The warning fans out: one soft ping per phone, in the order the beams arrive.
  const scale = [1319, 1175, 988, 1319, 1480, 1175, 988, 880, 1319, 1175, 988, 1480, 880];
  const followers = FILM_VEHICLES.filter((v) => !v.brake).length;
  for (let k = 0; k < followers; k++)
    fx(
      tone(`sin(${TAU}*${scale[k % scale.length]}*t)*exp(-24*t)`, 0.3),
      'volume=0.075',
      FX.downlinks[0] + 0.09 * k + 1.0,
    );
  // The alert chime in the car: clear, two tones, before the phone speaks.
  const spoken = CUES.find((c) => c.id === 'spoken')!;
  fx(
    tone(
      `0.5*(sin(${TAU}*988*t)+0.3*sin(${TAU}*1976*t))*exp(-8*t)+0.5*(sin(${TAU}*1319*(t-0.17))+0.3*sin(${TAU}*2638*(t-0.17)))*exp(-6*(t-0.17))*gte(t,0.17)`,
      1.1,
    ),
    'volume=0.36',
    spoken.t0,
  );
  // The SNS email flies to the operator: a soft whoosh, then a ding for the acknowledgement.
  const fly = FX.email[1] - FX.email[0];
  fx(
    noise('pink', fly + 0.3, 41),
    `highpass=f=420,lowpass=f=3400,volume='pow(sin(PI*t/${(fly + 0.3).toFixed(2)}),2)':eval=frame,volume=0.22`,
    FX.email[0],
  );
  fx(
    tone(
      `0.5*sin(${TAU}*1175*t)*exp(-7*t)+0.5*sin(${TAU}*1760*(t-0.12))*exp(-6*(t-0.12))*gte(t,0.12)`,
      1.0,
    ),
    'volume=0.2',
    FX.ack[0],
  );
  // Result and wordmark: a quiet, warm pad that fades with the film.
  const padLen = FILM_END_S - FX.result[0];
  fx(
    tone(
      `(sin(${TAU}*220*t)+0.8*sin(${TAU}*277.2*t)+0.7*sin(${TAU}*329.6*t)+0.4*sin(${TAU}*440*t))*(0.8+0.2*sin(${TAU}*0.25*t))`,
      padLen,
    ),
    `lowpass=f=1500,afade=t=in:d=1.4,afade=t=out:st=${(padLen - 1.6).toFixed(2)}:d=1.6,volume=0.018`,
    FX.result[0],
  );

  // Bed: low road rumble and a breath of wind in the fog, quieter in the high shots.
  const high = `between(t,${CUTS.publish + 1.5},${CUTS.spoken})+gte(t,${CUTS.aerial})`;
  out.push({
    input: noise('brown', FILM_END_S, 5),
    chain: `lowpass=f=170,volume='0.85-0.45*(${high})':eval=frame,afade=t=in:d=0.6,afade=t=out:st=${(FILM_END_S - 1.5).toFixed(2)}:d=1.5,volume=0.5`,
    at: 0,
    bus: 'bed',
  });
  out.push({
    input: noise('pink', FILM_END_S, 6),
    chain: `bandpass=f=520:width_type=h:w=520,tremolo=f=0.17:d=0.55,afade=t=in:d=0.8,afade=t=out:st=${(FILM_END_S - 1.5).toFixed(2)}:d=1.5,volume=0.06`,
    at: 0,
    bus: 'bed',
  });
  return out;
}

interface TrackInfo {
  file: string;
  bytes: number;
  durationS: number;
  lufs: number;
  peakDb: number;
}

function buildTrack(lang: Lang): { track: TrackInfo; clips: VoiceClip[]; phoneAt: number } {
  const clips: VoiceClip[] = [];
  for (const c of CUES) {
    if (c.id === 'spoken') continue;
    clips.push(narration(lang, c.id, c.t0 + 0.1, c.t1 - c.t0 - 0.12));
  }
  clips.push(narration(lang, 'outro', OUTRO_VOICE_S, FILM_END_S - OUTRO_VOICE_S - 0.5));

  const layers: Layer[] = clips.map((c) => ({
    input: ['-i', c.file],
    chain: `highpass=f=70,${gainTo(c.file)}${c.tempo > 1.001 ? `,atempo=${c.tempo.toFixed(4)}` : ''}`,
    at: c.at,
    bus: 'voice',
  }));
  // The phone's own voice: the clips Drive mode really plays, a little narrower than the narrator.
  const spoken = CUES.find((c) => c.id === 'spoken')!;
  const phoneAt = spoken.t0 + 0.45;
  const said = durationOf(join(root, 'public', 'voice', lang, 'stopped_ahead.mp3'));
  for (const [name, at] of [
    ['stopped_ahead', phoneAt],
    ['dist_300', phoneAt + said + 0.1],
  ] as const) {
    const clip = join(root, 'public', 'voice', lang, `${name}.mp3`);
    layers.push({
      input: ['-i', clip],
      chain: `aresample=48000,highpass=f=240,lowpass=f=4600,${gainTo(clip, SPEECH_LUFS - 1)}`,
      at,
      bus: 'voice',
    });
  }
  layers.push(...effects());

  const inputs: string[] = [];
  const graph: string[] = [];
  const buses: Record<Layer['bus'], string[]> = { voice: [], fx: [], bed: [] };
  layers.forEach((l, i) => {
    inputs.push(...l.input);
    const ms = Math.max(0, Math.round(l.at * 1000));
    graph.push(
      `[${i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=mono,${l.chain},adelay=${ms}:all=1[l${i}]`,
    );
    buses[l.bus].push(`[l${i}]`);
  });
  const sum = (bus: Layer['bus'], out: string): string =>
    `${buses[bus].join('')}amix=inputs=${buses[bus].length}:normalize=0:duration=longest,asetpts=N/SR/TB,apad=whole_dur=${FILM_END_S},atrim=0:${FILM_END_S}[${out}]`;
  graph.push(sum('voice', 'vraw'), sum('fx', 'fxraw'), sum('bed', 'bedraw'));
  // Speech sits at a broadcast level; the bed ducks under it; effects stay well below.
  graph.push('[vraw]asplit=3[v][vkey][vstem]');
  graph.push('[fxraw]asplit=2[fx][fxstem]');
  graph.push(
    '[bedraw][vkey]sidechaincompress=threshold=0.02:ratio=5:attack=30:release=500,asplit=2[bed][bedstem]',
  );
  graph.push(
    `[v][fx][bed]amix=inputs=3:normalize=0:duration=longest,alimiter=limit=0.89:level=0,apad=whole_dur=${FILM_END_S},atrim=0:${FILM_END_S},aformat=channel_layouts=stereo[out]`,
  );

  const wav = join(work, `film-${lang}.wav`);
  const script = join(work, `graph-${lang}.txt`);
  writeFileSync(script, graph.join(';\n'));
  // The three stems are written beside the mix, for anyone who wants to rebalance in an editor.
  const stem = (name: string): string => join(work, `film-${lang}-${name}.wav`);
  run(ffmpeg, [
    '-v',
    'error',
    '-y',
    ...inputs,
    '-/filter_complex',
    script,
    '-map',
    '[out]',
    wav,
    '-map',
    '[vstem]',
    stem('voice'),
    '-map',
    '[fxstem]',
    stem('effects'),
    '-map',
    '[bedstem]',
    stem('bed'),
  ]);

  const mp3 = join(outDir, `film-${lang}.mp3`);
  run(ffmpeg, [
    '-v',
    'error',
    '-y',
    '-i',
    wav,
    '-ac',
    '1',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '80k',
    mp3,
  ]);
  const meter = run(ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-i',
    wav,
    '-af',
    'ebur128=peak=true',
    '-f',
    'null',
    '-',
  ]);
  const lufs = Number(/I:\s+(-?[\d.]+) LUFS/.exec(meter.slice(meter.lastIndexOf('Summary')))?.[1]);
  const peakDb = Number(
    /Peak:\s+(-?[\d.]+) dBFS/.exec(meter.slice(meter.lastIndexOf('Summary')))?.[1],
  );
  if (exportDir) {
    const dest = resolve(exportDir);
    mkdirSync(dest, { recursive: true });
    copyFileSync(wav, join(dest, `film-${lang}.wav`));
    for (const name of ['voice', 'effects', 'bed'])
      copyFileSync(stem(name), join(dest, `film-${lang}-${name}.wav`));
    for (const c of clips)
      copyFileSync(join(voDir, `${lang}-${c.id}.mp3`), join(dest, `${lang}-${c.id}.mp3`));
  }
  return {
    track: {
      file: `film-${lang}.mp3`,
      bytes: statSync(mp3).size,
      durationS: Number(durationOf(wav).toFixed(3)),
      lufs,
      peakDb,
    },
    clips,
    phoneAt,
  };
}

const built = Object.fromEntries(LANGS.map((l) => [l, buildTrack(l)])) as Record<
  Lang,
  ReturnType<typeof buildTrack>
>;

if (misfits.length) throw new Error(`narration does not fit its subtitle:\n${misfits.join('\n')}`);

const manifest = {
  v: 1,
  endS: FILM_END_S,
  voice: { service: 'Amazon Polly', id: 'Kajal', engine: 'neural', languages: POLLY_LANG },
  tracks: Object.fromEntries(LANGS.map((l) => [l, built[l].track])),
  cues: built.en.clips.map((c, i) => ({
    id: c.id,
    at: Number(c.at.toFixed(3)),
    slotS: Number(c.slot.toFixed(3)),
    durS: Object.fromEntries(LANGS.map((l) => [l, Number(built[l].clips[i]!.durS.toFixed(3))])),
    tempo: Object.fromEntries(LANGS.map((l) => [l, Number(built[l].clips[i]!.tempo.toFixed(3))])),
  })),
  phoneVoiceAt: Number(built.en.phoneAt.toFixed(3)),
};
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

for (const l of LANGS) {
  const t = built[l].track;
  console.log(
    `${l}: ${t.file}  ${(t.bytes / 1024).toFixed(0)} KB  ${t.durationS} s  ${t.lufs} LUFS  peak ${t.peakDb} dBFS`,
  );
  for (const c of built[l].clips)
    console.log(
      `   ${c.id.padEnd(9)} at ${c.at.toFixed(2).padStart(6)}  ${c.durS.toFixed(2)} s in ${c.slot.toFixed(2)} s  tempo ${c.tempo.toFixed(3)}`,
    );
}
