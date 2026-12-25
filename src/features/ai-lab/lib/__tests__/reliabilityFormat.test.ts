import { describe, expect, it } from 'vitest';
import { formatReliability } from '../reliabilityFormat';

describe('formatReliability', () => {
  it('gives sorted percentages for passing once and passing every time', () => {
    expect(formatReliability({ 3: 0.95, 2: 0.8 }, { 2: 0.8, 3: 0.512 })).toEqual([
      'Passes at least once: in 2 tries 80%, in 3 tries 95%',
      'Passes every time: in 2 tries 80%, in 3 tries 51%',
    ]);
  });

  it('says nothing for a single try or no values', () => {
    expect(formatReliability({ 1: 0.8 }, { 1: 0.8 })).toEqual([]);
    expect(formatReliability({}, {})).toEqual([]);
  });
});
