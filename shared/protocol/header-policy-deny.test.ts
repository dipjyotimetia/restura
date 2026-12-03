import { describe, expect, it } from 'vitest';
import { REQUEST_DENY, sanitizeRequestHeaders } from './header-policy';

describe('request header deny list (P-7)', () => {
  it('drops hop-by-hop / undici-rejected request headers', () => {
    for (const h of ['keep-alive', 'expect', 'te']) expect(REQUEST_DENY.has(h)).toBe(true);
    expect(
      sanitizeRequestHeaders({
        'Keep-Alive': 'timeout=5',
        Expect: '100-continue',
        TE: 'trailers',
        'X-A': '1',
      })
    ).toEqual({ 'X-A': '1' });
  });
});
