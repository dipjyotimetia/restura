import { describe, expect, it } from 'vitest';
import {
  assertSafeTree,
  cloneArazzoDocument,
  looksLikeArazzo,
  MAX_ARAZZO_SOURCE_BYTES,
  parseArazzoDocument,
  parseStructuredText,
} from '../document';

describe('assertSafeTree limits', () => {
  it('refuses a tree nested deeper than the limit', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 70; i += 1) deep = [deep];
    expect(() => assertSafeTree(deep, 'Doc')).toThrow('Doc is nested too deeply.');
  });

  it('refuses a tree with too many nodes', () => {
    const wide = Array.from({ length: 200_001 }, () => ({}));
    expect(() => assertSafeTree(wide, 'Doc')).toThrow(/Doc has more than 200000 nodes/);
  });

  it('refuses a reused node and a forbidden key', () => {
    const shared = {};
    expect(() => assertSafeTree({ a: shared, b: shared }, 'Doc')).toThrow(/reuses a node/);
    expect(() => assertSafeTree(JSON.parse('{"__proto__":{}}'), 'Doc')).toThrow(
      /forbidden key '__proto__'/
    );
  });
});

describe('parseStructuredText', () => {
  it('refuses input over the size limit before parsing', () => {
    const big = 'a'.repeat(MAX_ARAZZO_SOURCE_BYTES + 1);
    expect(() => parseStructuredText(big, 'Source')).toThrow(/Source is larger than/);
  });

  it('wraps YAML syntax errors with the label', () => {
    expect(() => parseStructuredText('a: [1, 2', 'Source')).toThrow(
      /Source is not valid YAML or JSON: /
    );
  });
});

describe('parseArazzoDocument', () => {
  it('rejects a document without a top-level arazzo version', () => {
    expect(() => parseArazzoDocument('openapi: 3.0.0')).toThrow(/Not an Arazzo description/);
    expect(looksLikeArazzo(['arazzo'])).toBe(false);
  });

  it('clones a document deeply', () => {
    const original = { arazzo: '1.1.0', nested: { a: [1] } };
    const copy = cloneArazzoDocument(original);
    expect(copy).toEqual(original);
    expect(copy.nested).not.toBe(original.nested);
  });
});
