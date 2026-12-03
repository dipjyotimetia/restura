import { describe, expect, it } from 'vitest';
import { formatJsonLossless, prettyPrintJsonLossless } from './losslessJson';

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
