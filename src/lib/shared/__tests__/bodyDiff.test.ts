import { describe, expect, it } from 'vitest';
import { diffBodies, prettyForDiff } from '@/lib/shared/bodyDiff';
import { truncateForPersist } from '@/lib/shared/utils';

const list = (count: number, changed = -1) =>
  JSON.stringify(
    Array.from({ length: count }, (_, id) => ({ id, name: id === changed ? 'changed' : `n${id}` }))
  );
const changes = (left: string, right: string) =>
  diffBodies(left, right)
    .entries.filter((e) => e.op !== 'equal')
    .map((e) => `${e.op}:${e.text.trim()}`);

describe('prettyForDiff', () => {
  it('pretty-prints JSON bodies for a line diff and passes others through', () => {
    expect(prettyForDiff('{"a":1,"b":[2]}')).toBe('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
    expect(prettyForDiff('  [1]')).toBe('[\n  1\n]');
    expect(prettyForDiff('plain text')).toBe('plain text');
    expect(prettyForDiff('{broken')).toBe('{broken');
    expect(prettyForDiff(truncateForPersist('{"a":[1,2]}', 7))).toBe(
      '{\n  "a": [\n    1…[truncated 4 chars]'
    );
    const huge = `[${'1,'.repeat(600_000)}1]`;
    expect(prettyForDiff(huge)).toBe(huge);
  });
});

describe('diffBodies', () => {
  it('finds no difference in a long body sent twice', () => {
    const body = list(2000);
    expect(changes(body, body)).toEqual([]);
    expect(diffBodies(body, body).comparedChars).toBeUndefined();
  });

  it('compares a body history cut short with the same part of the whole one', () => {
    const kept = truncateForPersist(list(5000), 64 * 1024);
    expect(changes(kept, list(5000))).toEqual([]);
    expect(changes(list(5000), kept)).toEqual([]);
    expect(diffBodies(kept, list(5000)).comparedChars).toBe(64 * 1024);
    expect(changes(kept, list(5000, 3))).toContain('removed:"name": "n3"');
    // A shorter body is compared whole.
    expect(changes(kept, list(1)).length).toBeGreaterThan(1000);
  });

  it('cuts text that is not JSON alike too', () => {
    const text = 'line\n'.repeat(20_000);
    expect(changes(truncateForPersist(text, 1000), text)).toEqual([]);
    const odd = '[x] ]]] '.repeat(1000);
    expect(changes(truncateForPersist(odd, 1000), odd)).toEqual([]);
  });
});
