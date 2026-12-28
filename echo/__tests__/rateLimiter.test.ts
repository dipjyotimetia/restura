// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../index';
import { resetRateLimiter } from '../middleware/rateLimiter';

function makeRequest(ip = '1.2.3.4') {
  return app.request('http://localhost/ping', {
    method: 'GET',
    headers: { 'CF-Connecting-IP': ip },
  });
}

beforeEach(() => {
  resetRateLimiter();
});

describe('echo rate limiter', () => {
  it('allows requests under the limit', async () => {
    const res = await makeRequest();
    expect(res.status).not.toBe(429);
  });

  it('returns 429 with Retry-After once the per-IP limit is exceeded', async () => {
    for (let i = 0; i < 100; i++) {
      await makeRequest();
    }
    const res = await makeRequest();
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/rate limit exceeded/i);
  });

  it('tracks IPs independently', async () => {
    for (let i = 0; i < 100; i++) {
      await makeRequest('10.0.0.1');
    }
    expect((await makeRequest('10.0.0.1')).status).toBe(429);
    expect((await makeRequest('10.0.0.2')).status).not.toBe(429);
  });

  it('falls back to "unknown" key when CF-Connecting-IP is absent', async () => {
    const res = await app.request('http://localhost/ping', { method: 'GET' });
    expect(res.status).not.toBe(429);
  });
});

describe('echo rate limiter: Cloudflare binding', () => {
  const binding = (limit: (input: { key: string }) => Promise<{ success: boolean }>) => ({
    limit: vi.fn(limit),
  });
  const request = (path: string, env: object) =>
    app.request(
      `http://localhost${path}`,
      { headers: { 'CF-Connecting-IP': '2001:db8:1:2::9' } },
      env
    );

  it('asks the binding, with an IPv6 address counted as its network', async () => {
    const REQUEST_LIMITER = binding(async () => ({ success: false }));
    const res = await request('/ping', { REQUEST_LIMITER });
    expect(res.status).toBe(429);
    expect(REQUEST_LIMITER.limit).toHaveBeenCalledWith({ key: '2001:db8:1:2::/64|anon' });
  });

  it('uses the isolate limiter when the binding fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const REQUEST_LIMITER = binding(async () => Promise.reject(new Error('down')));
    for (let i = 0; i < 100; i++) await request('/ping', { REQUEST_LIMITER });
    expect((await request('/ping', { REQUEST_LIMITER })).status).toBe(429);
  });

  it('limits new polling sessions on their own', async () => {
    const REQUEST_LIMITER = binding(async () => ({ success: true }));
    const POLLING_SESSION_LIMITER = binding(async () => ({ success: false }));
    const env = { REQUEST_LIMITER, POLLING_SESSION_LIMITER };
    const refused = await request('/socket.io/?EIO=4&transport=polling', env);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({
      error: 'Rate limit exceeded. Maximum 10 requests per minute.',
    });
    expect((await request('/ping', env)).status).toBe(200);
  });
});
