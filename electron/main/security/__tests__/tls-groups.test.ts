import { describe, expect, it, vi } from 'vitest';
import {
  computePreferredEcdhCurve,
  defaultEcdhCurveProbe,
  describePqHybridSupport,
  getPreferredEcdhCurve,
  resetPreferredEcdhCurveCache,
  tlsGroupOptions,
} from '../tls-groups';

describe('computePreferredEcdhCurve', () => {
  it('puts the hybrid group first, keeping classical fallbacks', () => {
    expect(computePreferredEcdhCurve(() => true)).toBe('X25519MLKEM768:X25519:P-256:P-384');
  });

  it('tries alternate hybrid spellings before giving up', () => {
    const probe = vi.fn((c: string) => c.startsWith('x25519_mlkem768'));
    expect(computePreferredEcdhCurve(probe)).toBe('x25519_mlkem768:X25519:P-256:P-384');
  });

  it('returns undefined (runtime defaults) when no hybrid name is accepted', () => {
    expect(computePreferredEcdhCurve(() => false)).toBeUndefined();
  });
});

describe('describePqHybridSupport', () => {
  it('reports available for a hybrid-first list', () => {
    expect(describePqHybridSupport('X25519MLKEM768:X25519')).toEqual({
      available: true,
      ecdhCurve: 'X25519MLKEM768:X25519',
    });
  });
  it('reports unavailable for undefined', () => {
    expect(describePqHybridSupport(null)).toEqual({ available: false, ecdhCurve: undefined });
  });
});

describe('real runtime detection', () => {
  it('memoizes and agrees with the default probe', () => {
    resetPreferredEcdhCurveCache();
    const first = getPreferredEcdhCurve();
    expect(getPreferredEcdhCurve()).toBe(first);
    expect(tlsGroupOptions()).toEqual(first ? { ecdhCurve: first } : {});
    if (first) expect(defaultEcdhCurveProbe(first)).toBe(true);
  });
});
