import { describe, expect, it } from 'vitest';
import { defineParams, listParams, valuesOf } from '../src/params/index.js';

const P = defineParams('alert', {
  reactionTimeS: {
    value: 1.5,
    unit: 's',
    description: 'Driver perception-reaction time used for stopping distance.',
    range: [0.5, 3],
    provenance: { kind: 'LITERATURE', ref: 'Green (2000)' },
  },
  voiceEnabled: {
    value: true,
    unit: 'bool',
    description: 'Speak alerts.',
    provenance: { kind: 'ENGINEERING', ref: 'product', note: 'voice-first so drivers never touch the phone' },
  },
});

describe('parameter registry', () => {
  it('fills key and group and resolves values', () => {
    expect(P.reactionTimeS.key).toBe('reactionTimeS');
    expect(P.reactionTimeS.group).toBe('alert');
    expect(valuesOf(P)).toEqual({ reactionTimeS: 1.5, voiceEnabled: true });
    expect(valuesOf(P, { reactionTimeS: 2 }).reactionTimeS).toBe(2);
  });

  it('rejects out-of-range, wrong-type and unknown overrides', () => {
    expect(() => valuesOf(P, { reactionTimeS: 9 })).toThrow(/outside/);
    expect(() => valuesOf(P, { reactionTimeS: true as unknown as number })).toThrow(/expected number/);
    expect(() => valuesOf(P, { nope: 1 } as never)).toThrow(/unknown parameter/);
  });

  it('rejects bad definitions at load time', () => {
    expect(() =>
      defineParams('sim', {
        x: { value: 5, unit: 'm', description: 'd', range: [0, 1], provenance: { kind: 'PHYSICS', ref: 'r' } },
      }),
    ).toThrow(/outside/);
    expect(() =>
      defineParams('sim', {
        y: { value: 1, unit: 'm', description: 'd', provenance: { kind: 'ENGINEERING', ref: 'r' } },
      }),
    ).toThrow(/need a note/);
  });

  it('lists parameters across groups and refuses duplicates', () => {
    expect(listParams(P).map((d) => `${d.group}.${d.key}`)).toEqual(['alert.reactionTimeS', 'alert.voiceEnabled']);
    expect(() => listParams(P, P)).toThrow(/duplicate/);
  });
});
