/**
 * Duration of an MPEG audio Layer III (MP3) file by walking its frame headers. Polly does not
 * return durations, and the manifest needs them for countdown scheduling.
 */
const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export interface Mp3Info { frames: number; durationMs: number; sampleRate: number }

export function mp3Info(buf: Uint8Array): Mp3Info {
  let i = 0;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    // ID3v2: 10-byte header + syncsafe size (+10 if a footer is present)
    const size = ((buf[6]! & 0x7f) << 21) | ((buf[7]! & 0x7f) << 14) | ((buf[8]! & 0x7f) << 7) | (buf[9]! & 0x7f);
    i = 10 + size + ((buf[5]! & 0x10) !== 0 ? 10 : 0);
  }
  let frames = 0;
  let samples = 0;
  let sampleRate = 0;
  while (i + 4 <= buf.length) {
    const b1 = buf[i + 1]!;
    const b2 = buf[i + 2]!;
    const version = (b1 >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (b1 >> 1) & 0x03; // 1 = Layer III
    const bitrateIdx = (b2 >> 4) & 0x0f;
    const srIdx = (b2 >> 2) & 0x03;
    const valid = buf[i] === 0xff && (b1 & 0xe0) === 0xe0 && version !== 1 && layer === 1 && bitrateIdx > 0 && bitrateIdx < 15 && srIdx < 3;
    if (!valid) {
      i++;
      continue;
    }
    const sr = SAMPLE_RATES[version]![srIdx]!;
    const kbps = (version === 3 ? BITRATES_V1 : BITRATES_V2)[bitrateIdx]!;
    const padding = (b2 >> 1) & 0x01;
    const perFrame = version === 3 ? 1152 : 576;
    const length = Math.floor(((perFrame / 8) * kbps * 1000) / sr) + padding;
    const isInfo = frames === 0 && /Xing|Info/.test(Buffer.from(buf.subarray(i, Math.min(i + length, buf.length))).toString('latin1'));
    if (!isInfo) {
      frames++;
      samples += perFrame;
    }
    sampleRate = sr;
    i += length;
  }
  if (frames === 0) throw new Error('no MP3 frames found');
  return { frames, durationMs: Math.round((samples / sampleRate) * 1000), sampleRate };
}
