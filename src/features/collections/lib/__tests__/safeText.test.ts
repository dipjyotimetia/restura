import { describe, expect, it } from 'vitest';
import {
  assertImportTextSize,
  loadYamlBounded,
  MAX_IMPORT_TEXT_BYTES,
  parseImportFileContent,
  parseImportPastedContent,
  parseJsonBounded,
} from '../importers/safeText';

describe('import text guards (C-14)', () => {
  it('rejects text over the byte cap before parsing', () => {
    const big = 'a'.repeat(MAX_IMPORT_TEXT_BYTES + 1);
    expect(() => assertImportTextSize(big)).toThrow(/too large/);
    expect(() => parseJsonBounded(big)).toThrow(/too large/);
    expect(() => loadYamlBounded(big)).toThrow(/too large/);
    expect(() => assertImportTextSize('small')).not.toThrow();
  });

  it('counts bytes, not UTF-16 units', () => {
    const multibyte = '€'.repeat(Math.ceil(MAX_IMPORT_TEXT_BYTES / 3) + 1);
    expect(() => assertImportTextSize(multibyte)).toThrow(/too large/);
  });

  it('parseImportFileContent / parseImportPastedContent apply the guards', () => {
    const big = 'a'.repeat(MAX_IMPORT_TEXT_BYTES + 1);
    expect(() => parseImportFileContent(big, 'x.bru')).toThrow(/too large/);
    expect(() => parseImportPastedContent(big, 'curl')).toThrow(/too large/);
    expect(parseImportFileContent('a: 1', 'x.yaml')).toEqual({ a: 1 });
    expect(parseImportFileContent('{"a":1}', 'x.json')).toEqual({ a: 1 });
    expect(parseImportFileContent('GET /', 'x.http')).toBe('GET /');
    expect(parseImportPastedContent('a: 1', 'postman')).toEqual({ a: 1 });
    expect(parseImportPastedContent('curl x', 'curl')).toBe('curl x');
  });

  it('parses ordinary YAML including a small alias', () => {
    expect(loadYamlBounded('a: &x {k: 1}\nb: *x\n')).toEqual({ a: { k: 1 }, b: { k: 1 } });
  });

  it('rejects a billion-laughs alias bomb', () => {
    const levels = ['a: &a0 ["x","x","x","x","x","x","x","x","x","x"]'];
    for (let i = 1; i < 8; i++) {
      const prev = `*a${i - 1}`;
      levels.push(`a${i}: &a${i} [${Array(10).fill(prev).join(',')}]`);
    }
    expect(() => loadYamlBounded(levels.join('\n'))).toThrow(/alias expansion/);
  });

  it('applies YAML merge keys instead of keeping a literal "<<"', () => {
    const text = 'base: &b { type: object, x: 1 }\nuse:\n  <<: *b\n  x: 2\n';
    expect(loadYamlBounded(text)).toMatchObject({ use: { type: 'object', x: 2 } });
  });
});
