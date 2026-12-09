import { describe, expect, it } from 'vitest';
import { splitUrlUserinfo } from './url-userinfo';

describe('splitUrlUserinfo', () => {
  it('returns null when the URL has no userinfo or does not parse', () => {
    expect(splitUrlUserinfo('https://example.com/a?b=c')).toBeNull();
    expect(splitUrlUserinfo('not a url')).toBeNull();
  });

  it('splits on the last @ and percent-decodes both parts', () => {
    expect(splitUrlUserinfo('https://a%40b:p@ss@example.com/x?y=1#z')).toEqual({
      url: 'https://example.com/x?y=1#z',
      username: 'a@b',
      password: 'p@ss',
    });
  });

  it('keeps an @ in the path or query out of the userinfo', () => {
    expect(splitUrlUserinfo('https://u@example.com/a@b?c=d@e')).toEqual({
      url: 'https://example.com/a@b?c=d@e',
      username: 'u',
      password: '',
    });
  });

  it('falls back to WHATWG serialization for unusual spellings', () => {
    const r = splitUrlUserinfo('http:u:p@example.com/x');
    expect(r).toEqual({ url: 'http://example.com/x', username: 'u', password: 'p' });
  });

  it('keeps undecodable percent sequences as typed', () => {
    expect(splitUrlUserinfo('https://u:%E0%A4%A@example.com/')?.password).toBe('%E0%A4%A');
  });
});
