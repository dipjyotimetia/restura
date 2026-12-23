import { describe, expect, it } from 'vitest';
import { loadDataFile, parseDataFile } from '../dataLoader';

describe('parseDataFile', () => {
  it('ignores whitespace-only lines around the table', () => {
    expect(parseDataFile('  \r\na,b\r\n1,2\r\n  ')).toEqual([{ a: '1', b: '2' }]);
    expect(parseDataFile('name\nAda\n  \n')).toEqual([{ name: 'Ada' }]);
  });

  it('keeps empty cells at the edges of a tab-separated file', () => {
    expect(parseDataFile('a\tb\n1\t2\n3\t\n\t\n')).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '' },
      { a: '', b: '' },
    ]);
  });

  it('parses a CSV with a header row into string rows', () => {
    const rows = parseDataFile('name,age\nAda,36\nGrace,40');
    expect(rows).toEqual([
      { name: 'Ada', age: '36' },
      { name: 'Grace', age: '40' },
    ]);
  });

  it('parses a JSON array of objects, coercing values to strings', () => {
    const rows = parseDataFile('[{"id":1,"active":true},{"id":2,"active":false}]');
    expect(rows).toEqual([
      { id: '1', active: 'true' },
      { id: '2', active: 'false' },
    ]);
  });

  it('stringifies nested objects in JSON rows', () => {
    const rows = parseDataFile('[{"meta":{"k":"v"}}]');
    expect(rows[0]!.meta).toBe('{"k":"v"}');
  });

  it('auto-detects JSON vs CSV from the leading character', () => {
    expect(parseDataFile('[{"a":"1"}]')).toEqual([{ a: '1' }]);
    expect(parseDataFile('a\n1')).toEqual([{ a: '1' }]);
  });

  it('returns [] for empty input', () => {
    expect(parseDataFile('   ')).toEqual([]);
  });

  it('throws on non-array JSON', () => {
    expect(() => parseDataFile('{"a":1}', 'json')).toThrow(/array of objects/);
  });

  it('rejects non-object JSON rows like the CLI', () => {
    expect(() => parseDataFile('[1,2]', 'json')).toThrow('Data row 0 must be an object');
    expect(() => parseDataFile('[{"a":1},null]', 'json')).toThrow('Data row 1 must be an object');
    expect(() => parseDataFile('[[1]]', 'json')).toThrow('Data row 0 must be an object');
  });

  it('rejects empty files in loadDataFile like the CLI', async () => {
    await expect(loadDataFile(new File([''], 'a.csv'))).rejects.toThrow(/no rows/);
    await expect(loadDataFile(new File(['[]'], 'a.json'))).rejects.toThrow(/no rows/);
    await expect(loadDataFile(new File(['a,b\n'], 'a.csv'))).rejects.toThrow(/no rows/);
    await expect(loadDataFile(new File(['a\n1'], 'a.csv'))).resolves.toEqual([{ a: '1' }]);
  });
});
