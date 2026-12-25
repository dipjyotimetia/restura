import { describe, expect, it } from 'vitest';
import { diffLines, MAX_EDITS } from '@/lib/shared/line-diff';

const ops = (left: string, right: string) =>
  diffLines(left, right).entries.map((e) => `${e.op}:${e.text}`);

describe('diffLines', () => {
  it('emits only equal entries when inputs match', () => {
    expect(ops('a\nb\nc', 'a\nb\nc')).toEqual(['equal:a', 'equal:b', 'equal:c']);
  });

  it('marks the changed line as removed+added, keeps surrounding equal', () => {
    expect(ops('a\nB\nc', 'a\nb\nc')).toEqual(['equal:a', 'removed:B', 'added:b', 'equal:c']);
  });

  it('handles pure additions', () => {
    expect(ops('', 'x\ny')).toEqual(['added:x', 'added:y']);
  });

  it('handles pure removals', () => {
    expect(ops('x\ny', '')).toEqual(['removed:x', 'removed:y']);
  });

  it('handles interleaved diffs', () => {
    expect(ops('a\nb\nc', 'a\nx\nc')).toEqual(['equal:a', 'removed:b', 'added:x', 'equal:c']);
  });

  it('treats empty input as zero lines (no phantom blank)', () => {
    expect(ops('', '')).toEqual([]);
  });

  it('finds the shortest edit: either side rebuilds from the entries', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 200; round++) {
      const text = () =>
        Array.from({ length: random(12) + 1 }, () => 'abcd'.charAt(random(4))).join('\n');
      const [left, right] = [text(), text()];
      const { entries, gaveUp } = diffLines(left, right);
      const side = (skip: string) =>
        entries.flatMap((e) => (e.op === skip ? [] : [e.text])).join('\n');
      expect(gaveUp).toBe(false);
      expect([side('added'), side('removed')]).toEqual([left, right]);
    }
  });

  it('lines up long texts that differ in a few places', () => {
    const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i}`);
    const changed = lines.with(5, 'first').with(19_990, 'last');
    const { entries, gaveUp } = diffLines(lines.join('\n'), changed.join('\n'));
    expect(gaveUp).toBe(false);
    expect(entries.filter((e) => e.op !== 'equal').map((e) => `${e.op}:${e.text}`)).toEqual([
      'removed:line 5',
      'added:first',
      'removed:line 19990',
      'added:last',
    ]);
  });

  it('gives up on too many changes, and keeps the lines both start and end with', () => {
    const text = (word: string) =>
      ['same', ...Array.from({ length: MAX_EDITS }, (_, i) => `${word} ${i}`), 'end'].join('\n');
    const { entries, gaveUp } = diffLines(text('old'), text('new'));
    expect(gaveUp).toBe(true);
    expect(entries.map((e) => e.op).slice(0, 2)).toEqual(['equal', 'removed']);
    expect(entries.map((e) => e.op).slice(-2)).toEqual(['added', 'equal']);
  });
});
