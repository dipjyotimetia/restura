import { describe, expect, it } from 'vitest';
import { replaceVariableTokensInJson } from './json-string-scan';

describe('replaceVariableTokensInJson (#890)', () => {
  const mark = (text: string) =>
    replaceVariableTokensInJson(text, (name, raw, inString) =>
      name === 'keep' ? raw : `${name}:${inString ? 'in' : 'out'}`
    );

  it('reports whether each token sits inside a JSON string literal', () => {
    expect(mark('{"a":"{{x}}","b":{{y}}}')).toBe('{"a":"x:in","b":y:out}');
  });

  it('tracks escaped quotes and kept tokens like the text around them', () => {
    expect(mark('"\\"{{x}}" {{keep}} {{y}}')).toBe('"\\"x:in" {{keep}} y:out');
    expect(mark('{{keep}}')).toBe('{{keep}}');
  });

  it('returns text without tokens unchanged', () => {
    expect(mark('{"plain":true}')).toBe('{"plain":true}');
  });
});
