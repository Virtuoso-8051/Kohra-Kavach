import { describe, expect, it } from 'vitest';
import { BUNDLE_BUILT_ISO, bundleLabel } from '../src/lib/bundle';

describe('bundle stamp (which code is running on this phone)', () => {
  it('formats the build time in local time, short enough for the Drive card', () => {
    expect(bundleLabel(new Date(2026, 11, 20, 12, 5).toISOString())).toBe('20 Dec 12:05');
    expect(bundleLabel(new Date(2027, 0, 3, 7, 40).toISOString())).toBe('03 Jan 07:40');
  });

  it('says "dev" without a stamp (dev server, unit tests) or with a broken one', () => {
    expect(BUNDLE_BUILT_ISO).toBeNull();
    expect(bundleLabel()).toBe('dev');
    expect(bundleLabel('not a date')).toBe('dev');
  });
});
