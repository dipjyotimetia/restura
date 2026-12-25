import { describe, expect, it } from 'vitest';
import { parseJsonRows, rowText, uniqueHeaders } from './data-rows';

describe('data file rows', () => {
  it('keeps the types of a JSON file, and gives {{name}} text', () => {
    const [row] = parseJsonRows('[{"a":1,"b":true,"c":null,"d":{"e":"x"}," f ":"y","":0}]');
    expect(row).toEqual({ a: 1, b: true, c: null, d: { e: 'x' }, f: 'y' });
    expect(rowText(row ?? {})).toEqual({ a: '1', b: 'true', c: '', d: '{"e":"x"}', f: 'y' });
    expect(rowText({ u: undefined })).toEqual({ u: '' });
  });

  it('refuses anything but a list of objects', () => {
    expect(() => parseJsonRows('{}')).toThrow('array of objects');
    for (const row of ['1', 'null', '[]']) {
      expect(() => parseJsonRows(`[{}, ${row}]`)).toThrow('Data row 1 must be an object');
    }
  });

  it('gives repeated CSV columns names of their own', () => {
    expect(uniqueHeaders(['a', 'a', 'b', 'a'])).toEqual(['a', 'a_1', 'b', 'a_2']);
    expect(uniqueHeaders(['a', 'a_1', 'a'])).toEqual(['a', 'a_1', 'a_2']);
  });
});
