import { describe, expect, it } from 'vitest';
import {
  assertImportTextSize,
  loadYamlBounded,
  MAX_IMPORT_TEXT_BYTES,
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
});
