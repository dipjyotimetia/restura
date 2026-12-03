import { describe, expect, it } from 'vitest';
import { tryPrettyJson } from '../prettyJson';

describe('tryPrettyJson (T-5)', () => {
  it('pretty-prints JSON that round-trips', () => {
    expect(tryPrettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it('returns non-JSON text unchanged', () => {
    expect(tryPrettyJson('hello {')).toBe('hello {');
  });

  it('returns the raw text when a 64-bit integer would be rounded', () => {
    const raw = '{"id":9007199254740993}';
    expect(tryPrettyJson(raw)).toBe(raw);
  });
});
