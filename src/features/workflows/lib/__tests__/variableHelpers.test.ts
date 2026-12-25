import { describe, expect, it } from 'vitest';
import { injectString } from '../variableHelpers';

describe('injectString', () => {
  it('substitutes a simple variable', () => {
    expect(injectString('{{host}}/path', { host: 'example.com' })).toBe('example.com/path');
  });

  it('substitutes every occurrence', () => {
    expect(injectString('{{x}}-{{x}}', { x: 'a' })).toBe('a-a');
  });

  it('preserves $ metacharacters in the value (no String.replace pattern expansion)', () => {
    // Values containing $&, $1, $$, $` are regression-prone when passed as the
    // replacement string to String.replace. They must be inserted verbatim.
    expect(injectString('{{pw}}', { pw: 'pa$$word' })).toBe('pa$$word');
    expect(injectString('{{v}}', { v: '$&literal' })).toBe('$&literal');
    expect(injectString('{{v}}', { v: '$1$2' })).toBe('$1$2');
    expect(injectString('{{v}}', { v: 'a$`b' })).toBe('a$`b');
  });

  it('escapes regex metacharacters in keys', () => {
    expect(injectString('{{a.b}}', { 'a.b': 'ok' })).toBe('ok');
  });

  it('generates dynamic values last, also those a value brought in, unless a variable has the name', () => {
    expect(injectString('{{$timestamp}} {{at}}', { at: '{{ $timestamp }}' })).toMatch(
      /^\d{10} \d{10}$/
    );
    expect(injectString('{{$guid}}', { $guid: 'mine' })).toBe('mine');
    expect(injectString('{{$nope}}', {})).toBe('{{$nope}}');
    expect(injectString('{{$guid}}{{s}}', { s: 'x' }, ['s'])).toMatch(/^[0-9a-f-]{36}x$/);
  });

  it('leaves unresolved placeholders intact', () => {
    expect(injectString('{{missing}}', { other: 'x' })).toBe('{{missing}}');
  });

  it('returns empty/falsy input unchanged', () => {
    expect(injectString('', { a: 'b' })).toBe('');
  });

  it('accepts whitespace inside the braces, like every other resolver', () => {
    expect(injectString('{{ host }}/{{host}}', { host: 'h' })).toBe('h/h');
  });

  it('lets a value pull in a variable defined after it', () => {
    expect(injectString('{{url}}', { url: '{{ host }}/x', host: 'h' })).toBe('h/x');
  });
});
