import { describe, expect, it } from 'vitest';
import { unresolvedHostVariable } from './tokens';

describe('unresolvedHostVariable', () => {
  it('names a token left in the host', () => {
    expect(unresolvedHostVariable('https://{{base}}/anything')).toBe('base');
    expect(unresolvedHostVariable('https://api.{{ env }}.example.com')).toBe('env');
    expect(unresolvedHostVariable('{{host}}:8080/x')).toBe('host');
  });

  it('ignores tokens outside the host and URLs with none', () => {
    expect(
      unresolvedHostVariable('https://api.example.com/{{path}}?q={{q}}#{{h}}')
    ).toBeUndefined();
    expect(unresolvedHostVariable('https://api.example.com/x')).toBeUndefined();
  });

  it('skips tokens the caller substitutes later', () => {
    expect(unresolvedHostVariable('https://{{secretHost}}/x', (n) => n === 'secretHost')).toBe(
      undefined
    );
    expect(
      unresolvedHostVariable('https://{{secretHost}}.{{missing}}/x', (n) => n === 'secretHost')
    ).toBe('missing');
  });
});
