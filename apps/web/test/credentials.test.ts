import { describe, expect, it } from 'vitest';
import { tabIdentityCache, type IdentityCache } from '../src/lib/realtime/credentials';

/** A minimal sessionStorage. */
function memory(): IdentityCache & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const KEY = 'aws:cognito-identity-credentials:ap-south-1:pool:ANONYMOUS';

describe('guest identity cache: one identity per tab', () => {
  it('two tabs do not share an identity (one MQTT connection per client id: a shared one kicked the older tab out)', () => {
    const tabA = memory();
    const tabB = memory();
    const a = tabIdentityCache(() => tabA)!;
    const b = tabIdentityCache(() => tabB)!;
    a.setItem(KEY, 'ap-south-1:identity-a');
    expect(a.getItem(KEY)).toBe('ap-south-1:identity-a');
    // The other tab finds nothing, so it asks Cognito for its own identity.
    expect(b.getItem(KEY)).toBeNull();
    // A reload of the same tab keeps its identity.
    expect(tabIdentityCache(() => tabA)!.getItem(KEY)).toBe('ap-south-1:identity-a');
    a.removeItem(KEY);
    expect(a.getItem(KEY)).toBeNull();
  });

  it('unusable storage never breaks the connection: no cache, or errors swallowed', () => {
    // No sessionStorage at all (or access denied): the SDK default is used.
    expect(tabIdentityCache(() => undefined)).toBeUndefined();
    expect(
      tabIdentityCache(() => {
        throw new Error('SecurityError');
      }),
    ).toBeUndefined();
    // Storage that fails later (quota exceeded): get -> null, set and remove do not throw.
    let broken = false;
    const flaky: IdentityCache = {
      getItem: () => {
        if (broken) throw new Error('boom');
        return null;
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('boom');
      },
    };
    const c = tabIdentityCache(() => flaky)!;
    broken = true;
    expect(c.getItem(KEY)).toBeNull();
    expect(() => c.setItem(KEY, 'x')).not.toThrow();
    expect(() => c.removeItem(KEY)).not.toThrow();
  });
});
