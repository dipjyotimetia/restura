import { describe, expect, it } from 'vitest';
import { quoteBareTokens } from './jsonVariableTokens';

describe('quoteBareTokens', () => {
  it('quotes a bare token and leaves tokens inside strings alone', () => {
    expect(quoteBareTokens('{"n": {{n}}, "s": "a {{b}}"}')).toBe('{"n": "{{n}}", "s": "a {{b}}"}');
  });

  it('labels bare tokens', () => {
    expect(quoteBareTokens('[{{a}}, {{ b }}]', (t) => `<${t}>`)).toBe('["<{{a}}>", "<{{ b }}>"]');
  });

  it('is not fooled by escaped quotes', () => {
    const text = String.raw`{"a": "x\" {{n}} \"y", "b": {{n}}}`;
    expect(JSON.parse(quoteBareTokens(text))).toEqual({ a: 'x" {{n}} "y', b: '{{n}}' });
  });

  it('returns text without tokens unchanged', () => {
    expect(quoteBareTokens('{"a": {"b": {}}}')).toBe('{"a": {"b": {}}}');
  });
});
