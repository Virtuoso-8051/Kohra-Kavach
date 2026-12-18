import { describe, expect, it } from 'vitest';
import { mapStyleUrl } from '../web-config/aws.js';
import { mp3Info } from '../voice/mp3.js';
import { VOICE_CLIP, VOICE_TEXT, distanceClipId, safeSpeedClipId } from '../../apps/web/src/lib/audio/voiceLibrary.js';
import { percentile, presignIotWssUrl } from './presign.js';

const creds = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' };
const now = new Date(Date.UTC(2026, 11, 18, 9, 0, 0));

describe('IoT presigned URL', () => {
  it('signs for iotdevicegateway and appends the token after signing', async () => {
    const a = new URL(await presignIotWssUrl({ endpoint: 'abc-ats.iot.ap-south-1.amazonaws.com', region: 'ap-south-1', credentials: { ...creds, sessionToken: 'T1+/=' }, now }));
    const b = new URL(await presignIotWssUrl({ endpoint: 'abc-ats.iot.ap-south-1.amazonaws.com', region: 'ap-south-1', credentials: { ...creds, sessionToken: 'T2' }, now }));
    expect(a.protocol).toBe('wss:');
    expect(a.pathname).toBe('/mqtt');
    expect(a.searchParams.get('X-Amz-Credential')).toBe('AKIDEXAMPLE/20261218/ap-south-1/iotdevicegateway/aws4_request');
    expect(a.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(a.searchParams.get('X-Amz-Security-Token')).toBe('T1+/=');
    expect(a.search.endsWith('X-Amz-Security-Token=T1%2B%2F%3D')).toBe(true);
    // The token is not part of the signature.
    expect(a.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(a.searchParams.get('X-Amz-Signature')).toBe(b.searchParams.get('X-Amz-Signature'));
  });

  it('percentile uses nearest rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
  });
});

describe('map style URLs', () => {
  it('builds Maps v2 descriptor URLs with the key, scheme and Indian political view', () => {
    expect(mapStyleUrl('ap-south-1', 'Standard', 'v1.public.a+b', 'Light')).toBe(
      'https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Standard/descriptor?key=v1.public.a%2Bb&color-scheme=Light&political-view=IND',
    );
    expect(mapStyleUrl('ap-south-1', 'Hybrid', 'k')).toBe('https://maps.geo.ap-south-1.amazonaws.com/v2/styles/Hybrid/descriptor?key=k&political-view=IND');
  });
});

describe('voice library', () => {
  it('covers every web cue, countdowns and safe speeds 20..100 in both languages', () => {
    const ids = Object.keys(VOICE_TEXT);
    for (const id of [...Object.values(VOICE_CLIP), distanceClipId(500), distanceClipId(300), distanceClipId(150), safeSpeedClipId(20), safeSpeedClipId(100)]) {
      expect(ids).toContain(id);
    }
    expect(ids.filter((i) => i.startsWith('fog_safe_speed_'))).toHaveLength(9);
    for (const id of ids) expect(VOICE_TEXT[id]!.en && VOICE_TEXT[id]!.hi).toBeTruthy();
  });

  it('measures MP3 duration from frame headers, skipping ID3 and junk', () => {
    // MPEG-2 Layer III, 48 kbps, 24 kHz: 144-byte frames of 576 samples (24 ms).
    const frame = new Uint8Array(144);
    frame.set([0xff, 0xf3, 0x64, 0xc0]);
    const id3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 1, 2, 3, 4, 5]);
    const parts = [id3, new Uint8Array([0, 1, 2]), ...Array.from({ length: 50 }, () => frame)];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      buf.set(p, o);
      o += p.length;
    }
    expect(mp3Info(buf)).toEqual({ frames: 50, durationMs: 1200, sampleRate: 24000 });
    expect(() => mp3Info(new Uint8Array(10))).toThrow();
  });
});
