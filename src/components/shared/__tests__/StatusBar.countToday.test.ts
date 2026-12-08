import { describe, expect, it } from 'vitest';
import { countToday } from '../StatusBar';

describe('countToday', () => {
  const now = new Date(2026, 4, 15, 13, 30);
  const at = (d: number, h: number, m = 0) => new Date(2026, 4, d, h, m).getTime();

  it('counts only entries on the local day of now (matches toDateString)', () => {
    const history = [
      { timestamp: at(15, 0, 0) },
      { timestamp: at(15, 23, 59) },
      { timestamp: at(14, 23, 59) },
      { timestamp: at(16, 0, 0) },
      { timestamp: at(15, 9) },
    ];
    const expected = history.filter(
      (h) => new Date(h.timestamp).toDateString() === now.toDateString()
    ).length;
    expect(countToday(history, now)).toBe(3);
    expect(countToday(history, now)).toBe(expected);
  });

  it('returns 0 for empty history', () => {
    expect(countToday([], now)).toBe(0);
  });
});
