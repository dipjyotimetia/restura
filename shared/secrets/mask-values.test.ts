import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { maskText } from './mask-values';

describe('maskText', () => {
  const secret = "Pa'ss wörd&1+";

  it.each([
    ['form', new URLSearchParams({ a: secret }).toString()],
    ['query', new URL(`https://h/?a=${secret.replaceAll('&', '%26')}`).href],
    ['component', encodeURIComponent(secret)],
    ['JSON', JSON.stringify({ a: `${secret}"` })],
  ])('hides it as %s', (_kind, text) => {
    expect(maskText(text, [secret, `${secret}"`, secret.replaceAll('&', '%26')])).toContain(
      '[redacted]'
    );
  });

  it('hides a host name, which URLs write in lower case', () => {
    expect(maskText(new URL('https://Tenant-A.test/x').href, ['Tenant-A'])).toBe(
      'https://[redacted].test/x'
    );
  });

  it('hides it inside any base64 text', () => {
    fc.assert(
      fc.property(fc.string(), fc.string({ minLength: 6 }), fc.string(), (before, value, after) => {
        const text = Buffer.from(before + value + after).toString('base64');
        expect(maskText(text, [value])).toContain('[redacted]');
      })
    );
  });

  it('leaves short values and other text alone', () => {
    expect(maskText('abc is a word', ['abc', ''])).toBe('abc is a word');
  });
});
