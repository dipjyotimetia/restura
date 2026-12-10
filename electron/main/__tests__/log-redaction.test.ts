import { describe, expect, it } from 'vitest';
import { redactLogString, redactLogValue } from '../lifecycle/log-redaction';

describe('log redaction', () => {
  it('strips URL userinfo, query and fragment inside free text', () => {
    expect(redactLogString('GET https://u:p@h.test/a?api_key=1234567890#x -> 500')).toBe(
      'GET https://h.test/a -> 500'
    );
  });

  it('masks bearer tokens and control characters', () => {
    expect(redactLogString('Bearer abcdefghijklmnop')).toBe('[REDACTED]');
    expect(redactLogString('a\u001b[31mb')).not.toContain('\u001b');
  });

  it('redacts sensitive keys, nested values and errors, and survives cycles', () => {
    const cyclic: Record<string, unknown> = { ok: 1 };
    cyclic.self = cyclic;
    const out = redactLogValue({
      headers: { a: 'b' },
      clientSecret: 'x',
      nested: { password: 'p', status: 200 },
      err: new Error('failed https://h.test/?token=abcdefghijk'),
      cyclic,
    }) as {
      headers: unknown;
      clientSecret: unknown;
      nested: unknown;
      err: { message: string };
      cyclic: { self: unknown };
    };
    expect(out.headers).toBe('[REDACTED]');
    expect(out.clientSecret).toBe('[REDACTED]');
    expect(out.nested).toEqual({ password: '[REDACTED]', status: 200 });
    expect(out.err.message).toBe('failed https://h.test/');
    expect(out.cyclic.self).toBe('[Circular]');
  });
});

describe('log redaction extras', () => {
  it('masks wider key variants and marks truncated keys', () => {
    const big = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i]));
    const out = redactLogValue({ ...big, sessionId: 's', jwt: 'j', xAuthorization: 'a' }) as Record<
      string,
      unknown
    >;
    expect(out['_truncatedKeys']).toBe(13);
    const small = redactLogValue({ sessionId: 's', jwt: 'j', xAuthorization: 'a' });
    expect(small).toEqual({
      sessionId: '[REDACTED]',
      jwt: '[REDACTED]',
      xAuthorization: '[REDACTED]',
    });
  });
});

describe('renderer-controlled input', () => {
  it('redacts bearer/token messages and bounds huge input', () => {
    expect(
      redactLogString('Unhandled: Bearer abcdefghijklmnop at https://a.test/?token=zzzzzzzzzz')
    ).toBe('Unhandled: [REDACTED] at https://a.test/');
    const t0 = Date.now();
    const out = redactLogString('eyJ'.repeat(500_000));
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(out.length).toBeLessThan(2100);
  });
});
