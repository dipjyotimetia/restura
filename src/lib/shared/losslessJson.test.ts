import { describe, expect, it } from 'vitest';
import { formatJsonLossless, parseJsonLossless, prettyPrintJsonLossless } from './losslessJson';

describe('prettyPrintJsonLossless', () => {
  it('matches JSON.stringify layout for ordinary documents', () => {
    const docs = [
      '{"a":1,"b":[1,2,{"c":null}],"d":{},"e":[],"f":"x y","g":true}',
      '[[],[[]],{"a":{"b":{}}}]',
      '  {\n"k" :  [ 1 , 2 ]\n}  ',
      '"just a string"',
      '42',
      '{"s":"quote \\" brace } comma , colon :"}',
    ];
    for (const d of docs) {
      expect(prettyPrintJsonLossless(d)).toBe(JSON.stringify(JSON.parse(d), null, 2));
    }
  });

  it('keeps integers beyond 2^53 and 1.0 / exponent literals verbatim', () => {
    const out = prettyPrintJsonLossless('{"id":1234567890123456789,"v":1.0,"e":1E3,"n":-0.50}');
    expect(out).toBe('{\n  "id": 1234567890123456789,\n  "v": 1.0,\n  "e": 1E3,\n  "n": -0.50\n}');
    // The lossy round trip is what we are avoiding.
    expect(JSON.stringify(JSON.parse('{"id":1234567890123456789}'))).not.toContain(
      '1234567890123456789'
    );
  });

  it('keeps key order, including numeric-like keys and duplicates', () => {
    const out = prettyPrintJsonLossless('{"b":1,"2":2,"a":3,"1":4,"a":5}');
    expect(out).toBe('{\n  "b": 1,\n  "2": 2,\n  "a": 3,\n  "1": 4,\n  "a": 5\n}');
  });

  it('returns undefined / the input for invalid JSON', () => {
    expect(prettyPrintJsonLossless('{"a":')).toBeUndefined();
    expect(formatJsonLossless('not json')).toBe('not json');
  });
});

describe('parseJsonLossless', () => {
  it('keeps numbers a double would round, and leaves the rest as plain numbers', () => {
    const text = '{"id":12345678901234567890,"big":1e400,"pi":3.14159265358979323846,"n":1.10}';
    const value = parseJsonLossless(text) as Record<string, unknown>;
    expect(String(value.id)).toBe('12345678901234567890');
    expect(String(value.big)).toBe('1e400');
    expect(value.n).toBe(1.1);
    expect(JSON.stringify(value)).toBe(text.replace('1.10', '1.1'));
  });

  it('has no keys to walk into and compares as a number', () => {
    const id = parseJsonLossless('12345678901234567890') as unknown as number;
    expect(Object.keys(id)).toEqual([]);
    expect(id > 5).toBe(true);
  });

  it('gives plain numbers in a browser without JSON source access', () => {
    const id = parseJsonLossless('12345678901234567890');
    const native = JSON as { rawJSON?: unknown };
    const rawJSON = Object.getOwnPropertyDescriptor(native, 'rawJSON');
    if (!rawJSON) throw new Error('this Node has no JSON.rawJSON');
    delete native.rawJSON;
    try {
      expect(parseJsonLossless('[12345678901234567890]')).toEqual([Number('12345678901234567890')]);
      expect(JSON.stringify([id])).toBe('[12345678901234567000]');
    } finally {
      Object.defineProperty(native, 'rawJSON', rawJSON);
    }
  });

  it('throws on invalid JSON', () => {
    expect(() => parseJsonLossless('{')).toThrow(SyntaxError);
  });
});
