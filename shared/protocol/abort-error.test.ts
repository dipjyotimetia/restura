import { describe, expect, it } from 'vitest';
import { isAbortError } from './abort-error';
import { executeHttpProxy } from './http-proxy';

const named = (message: string) => Object.assign(new Error(message), { name: 'AbortError' });

describe('isAbortError', () => {
  it('is true for a cancelled request only', () => {
    expect(isAbortError(named('This operation was aborted'))).toBe(true);
    expect(isAbortError(named('Proxy response (407) !== 200 when HTTP Tunneling'))).toBe(false);
    expect(isAbortError(new Error('boom'))).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
  });
});

it('a refused proxy sign-in is reported as itself, not as a timeout', async () => {
  const result = await executeHttpProxy(
    { method: 'GET', url: 'https://api.example.com/', headers: {} } as never,
    () => Promise.reject(named('Proxy response (407) !== 200 when HTTP Tunneling')),
    { allowLocalhost: false }
  );
  expect(result).toMatchObject({
    ok: false,
    status: 502,
    payload: { error: expect.stringContaining('407') },
  });
});
