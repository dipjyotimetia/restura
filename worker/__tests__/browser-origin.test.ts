// @vitest-environment node
/**
 * Finding #3: the hosted SPA inlines the proxy token, so in token mode the
 * Worker also checks that a token-bearing request comes from a browser on an
 * allowed origin (`browserOriginRefusal`). Self-host keeps accepting curl /
 * CLI callers unless REQUIRE_BROWSER_ORIGIN=true.
 */
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { proxyAuthMiddleware } from '../app';
import type { Env } from '../env';
import { resetAuthFailureLimiter } from '../middleware/authFailureLimiter';

const TOKEN = 'test-proxy-token-0123456789-abcdefghij';
const HOSTED: Env = {
  ENVIRONMENT: 'production',
  WORKER_PROXY_TOKEN: TOKEN,
  ALLOWED_ORIGIN: 'https://restura.dev,https://*.restura.pages.dev',
  REQUIRE_BROWSER_ORIGIN: 'true',
};
const SELF_HOST: Env = { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: TOKEN };

function call(headers: Record<string, string>, env: Env, url = 'https://api.restura.dev/api/x') {
  const app = new Hono<{ Bindings: Env }>();
  app.use('/api/*', proxyAuthMiddleware);
  app.get('/api/x', (c) => c.text('ok'));
  return app.request(url, { headers: { 'X-Restura-Proxy-Token': TOKEN, ...headers } }, env);
}

beforeEach(() => resetAuthFailureLimiter());

describe('token mode on the hosted Worker (REQUIRE_BROWSER_ORIGIN=true)', () => {
  it.each([
    ['the production SPA', { Origin: 'https://restura.dev', 'Sec-Fetch-Site': 'same-site' }],
    ['a Pages preview', { Origin: 'https://pr-12.restura.pages.dev' }],
    ['a same-origin request without Origin', { 'Sec-Fetch-Site': 'same-origin' }],
  ])('admits %s', async (_name, headers) => {
    expect((await call(headers, HOSTED)).status).toBe(200);
  });

  it.each([
    ['another site', { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }],
    ['a look-alike host', { Origin: 'https://restura.dev.evil.example' }],
    ['a nested preview subdomain', { Origin: 'https://a.b.restura.pages.dev' }],
    ['a cross-site request without Origin', { 'Sec-Fetch-Site': 'cross-site' }],
    ['curl (neither header)', {}],
  ])('refuses %s with 403 even with the right token', async (_name, headers) => {
    const res = await call(headers, HOSTED);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  });

  it('does not count a refused origin as a failed login', async () => {
    for (let i = 0; i < 15; i++) {
      expect((await call({ Origin: 'https://evil.example' }, HOSTED)).status).toBe(403);
    }
    expect((await call({ Origin: 'https://restura.dev' }, HOSTED)).status).toBe(200);
  });

  it('still answers 401 for a wrong token from an allowed origin', async () => {
    const res = await call(
      { Origin: 'https://restura.dev', 'X-Restura-Proxy-Token': 'wrong-token' },
      HOSTED
    );
    expect(res.status).toBe(401);
  });
});

describe('token mode on self-host (flag off by default)', () => {
  it('keeps accepting curl / CLI callers that send no browser headers', async () => {
    expect((await call({}, SELF_HOST, 'http://restura.corp/api/x')).status).toBe(200);
    const listed = { ...SELF_HOST, ALLOWED_ORIGIN: 'https://ui.corp.example' };
    expect((await call({}, listed, 'http://restura.corp/api/x')).status).toBe(200);
  });

  it('with ALLOWED_ORIGIN set, refuses a browser page on another site', async () => {
    const env = { ...SELF_HOST, ALLOWED_ORIGIN: 'https://ui.corp.example' };
    const url = 'http://restura.corp/api/x';
    expect((await call({ Origin: 'https://evil.example' }, env, url)).status).toBe(403);
    expect((await call({ Origin: 'https://ui.corp.example' }, env, url)).status).toBe(200);
  });

  it('admits its own SPA behind a TLS-terminating proxy (same host, other scheme)', async () => {
    const env = { ...SELF_HOST, ALLOWED_ORIGIN: 'https://ui.corp.example' };
    const res = await call({ Origin: 'https://restura.corp' }, env, 'http://restura.corp/api/x');
    expect(res.status).toBe(200);
  });

  it('without ALLOWED_ORIGIN or the flag, leaves Origin to CORS as before', async () => {
    const res = await call({ Origin: 'https://evil.example' }, SELF_HOST);
    expect(res.status).toBe(200);
  });

  it('REQUIRE_BROWSER_ORIGIN=true refuses curl on self-host too', async () => {
    const env = { ...SELF_HOST, REQUIRE_BROWSER_ORIGIN: 'true' };
    expect((await call({}, env, 'http://restura.corp/api/x')).status).toBe(403);
    const sameHost = { Origin: 'http://restura.corp' };
    expect((await call(sameHost, env, 'http://restura.corp/api/x')).status).toBe(200);
  });
});
