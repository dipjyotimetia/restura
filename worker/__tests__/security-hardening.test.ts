// @vitest-environment node
/**
 * Hardening regressions: auth-failure throttling, minimum proxy-token length,
 * dev-bypass socket-peer check, self-host security headers, MCP body cap and
 * the production rate-limit binding failing over to the isolate limiter.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app';
import type { Env } from '../env';
import { resetAuthFailureLimiter } from '../middleware/authFailureLimiter';
import {
  rateLimitMiddleware,
  resetRateLimiter,
  socketClientIpMiddleware,
} from '../middleware/rateLimiter';
import {
  parseHeadersFile,
  parseVisualizerSandboxHeaders,
  securityHeadersMiddleware,
} from '../middleware/securityHeaders';

const TOKEN = 'test-proxy-token-0123456789-abcdefghij';
const PROD: Env = { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: TOKEN };

const app = createApp({ tcpProxy: {} as never, websocketHandler: async (c) => c.text('x') });

function call(headers: Record<string, string>, env: Env, p = '/api/ws-ticket') {
  return app.request(
    `http://localhost${p}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: '{}',
    },
    env
  );
}

beforeEach(() => {
  resetAuthFailureLimiter();
  resetRateLimiter();
});

describe('failed proxy auth is throttled per client IP', () => {
  const bad = (ip: string) =>
    call({ 'CF-Connecting-IP': ip, 'x-restura-proxy-token': 'nope' }, PROD);

  it('answers 429 once an IP has racked up too many 401s', async () => {
    for (let i = 0; i < 10; i++) expect((await bad('203.0.113.1')).status).toBe(401);
    const res = await bad('203.0.113.1');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });

  it('does not affect other IPs, and a valid token from a clean IP still passes', async () => {
    for (let i = 0; i < 12; i++) await bad('203.0.113.1');
    expect((await bad('203.0.113.2')).status).toBe(401);
    const ok = await call(
      { 'CF-Connecting-IP': '203.0.113.3', 'x-restura-proxy-token': TOKEN },
      PROD
    );
    expect(ok.status).not.toBe(401);
    expect(ok.status).not.toBe(429);
  });

  it('a valid token still passes from an IP that is over the failure budget (shared NAT / proxy)', async () => {
    for (let i = 0; i < 12; i++) await bad('203.0.113.5');
    expect((await bad('203.0.113.5')).status).toBe(429);
    const ok = await call(
      { 'CF-Connecting-IP': '203.0.113.5', 'x-restura-proxy-token': TOKEN },
      PROD
    );
    expect(ok.status).not.toBe(401);
    expect(ok.status).not.toBe(429);
  });

  it('successful requests never count against the failure budget', async () => {
    for (let i = 0; i < 15; i++) {
      const ok = await call(
        { 'CF-Connecting-IP': '203.0.113.4', 'x-restura-proxy-token': TOKEN },
        PROD
      );
      expect(ok.status).not.toBe(401);
      expect(ok.status).not.toBe(429);
    }
  });
});

describe('WORKER_PROXY_TOKEN minimum length', () => {
  it('fails closed with 503 for a token shorter than 32 characters', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const short = 'a'.repeat(31);
    const res = await call(
      { 'x-restura-proxy-token': short },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: short }
    );
    expect(res.status).toBe(503);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('at least 32'));
    err.mockRestore();
  });

  it('accepts a token of exactly 32 characters', async () => {
    const t = 'b'.repeat(32);
    const res = await call(
      { 'x-restura-proxy-token': t },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: t }
    );
    expect(res.status).not.toBe(503);
    expect(res.status).not.toBe(401);
  });
});

describe('dev bypass on Node also requires a loopback socket peer', () => {
  const DEV: Env = { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' };
  function nodeApp(peer: string | undefined, trustProxy = false) {
    const a = new Hono<{ Bindings: Env }>();
    a.use(
      '*',
      socketClientIpMiddleware(() => peer, trustProxy)
    );
    createApp({ tcpProxy: {} as never, websocketHandler: async (c) => c.text('x') }, a);
    return a;
  }
  const post = (a: Hono<{ Bindings: Env }>) =>
    a.request(
      'http://localhost/api/ws-ticket',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      DEV
    );

  it.each(['203.0.113.9', '192.168.1.5', undefined])(
    'refuses a non-loopback peer (%s) even with a loopback Host',
    async (peer) => {
      expect((await post(nodeApp(peer))).status).toBe(403);
    }
  );

  it.each(['127.0.0.1', '127.1.2.3', '::1', '::ffff:127.0.0.1'])(
    'allows loopback peer %s',
    async (peer) => {
      expect((await post(nodeApp(peer))).status).not.toBe(403);
    }
  );

  it('keeps the loopback check under TRUST_PROXY', async () => {
    expect((await post(nodeApp('203.0.113.9', true))).status).toBe(403);
  });

  it('accepts a container bridge peer only with DEV_BYPASS_ALLOW_REMOTE_PEER=true', async () => {
    const a = nodeApp('172.17.0.1');
    const req = (env: Env) =>
      a.request(
        'http://localhost/api/ws-ticket',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
        env
      );
    expect((await req(DEV)).status).toBe(403);
    expect((await req({ ...DEV, DEV_BYPASS_ALLOW_REMOTE_PEER: 'true' })).status).not.toBe(403);
  });
});

describe('self-host security headers', () => {
  const headersFile = fs.readFileSync(path.resolve(__dirname, '../../public/_headers'), 'utf8');
  const policy = parseHeadersFile(headersFile);

  it('parses the global block of public/_headers (single source of truth)', () => {
    expect(policy['content-security-policy']).toContain("default-src 'self'");
    expect(policy['x-frame-options']).toBe('DENY');
    expect(policy['x-content-type-options']).toBe('nosniff');
    expect(policy['referrer-policy']).toBeTruthy();
    expect(policy['permissions-policy']).toBeTruthy();
    expect(policy['strict-transport-security']).toBeTruthy();
    expect(policy['cache-control']).toBeUndefined();
  });

  function spa(trustProxy = false) {
    const a = new Hono();
    a.use('*', securityHeadersMiddleware(policy, trustProxy));
    a.get('/', (c) => c.html('<p>hi</p>'));
    a.get('/raw', () => new Response('raw'));
    a.get('/api/x', (c) => c.json({}));
    return a;
  }
  const hsts = async (a: Hono, url: string, init?: RequestInit) =>
    (await a.request(url, init)).headers.get('strict-transport-security');

  it('sets CSP, framing, nosniff, referrer and permissions policy on SPA responses', async () => {
    for (const p of ['/', '/raw']) {
      const res = await spa().request(`http://localhost${p}`);
      expect(res.headers.get('content-security-policy')).toBe(policy['content-security-policy']);
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBeTruthy();
      expect(res.headers.get('permissions-policy')).toBeTruthy();
    }
  });

  it("gives the visualizer's sandbox page its own policy, and only that page", async () => {
    const sandbox = parseVisualizerSandboxHeaders(headersFile);
    const a = new Hono();
    a.use('*', securityHeadersMiddleware(policy, false, sandbox));
    a.get('*', (c) => c.html('<p>hi</p>'));

    const page = await a.request('http://localhost/visualizer-sandbox.html');
    const csp = page.headers.get('content-security-policy') ?? '';
    // Inline templates run, but isolated from the app's origin and the network.
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'unsafe-inline'");
    expect(csp).toMatch(/sandbox allow-scripts$/);
    expect(csp).toContain("frame-ancestors 'self'");
    expect(page.headers.get('x-frame-options')).toBeNull();
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');

    for (const p of ['/', '/index.html', '/visualizer-sandbox.html/x']) {
      const res = await a.request(`http://localhost${p}`);
      expect(res.headers.get('content-security-policy')).toBe(policy['content-security-policy']);
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('leaves /api responses alone', async () => {
    const res = await spa().request('http://localhost/api/x');
    expect(res.headers.get('content-security-policy')).toBeNull();
  });

  it('sends HSTS only over https (or trusted x-forwarded-proto=https)', async () => {
    expect(await hsts(spa(), 'http://localhost/')).toBeNull();
    expect(await hsts(spa(), 'https://example.test/')).toBeTruthy();
    const fwd = { headers: { 'x-forwarded-proto': 'https' } };
    expect(await hsts(spa(false), 'http://localhost/', fwd)).toBeNull();
    expect(await hsts(spa(true), 'http://localhost/', fwd)).toBeTruthy();
  });
});

describe('/api/mcp body cap', () => {
  it('refuses a body over 1 MiB with 413', async () => {
    const res = await app.request(
      'http://localhost/api/mcp',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-restura-proxy-token': TOKEN,
          'content-length': String(2 * 1024 * 1024),
        },
        body: '{}',
      },
      PROD
    );
    expect(res.status).toBe(413);
  });
});

describe('production rate-limit binding', () => {
  const hit = (env: Env) =>
    new Hono<{ Bindings: Env }>()
      .use('*', rateLimitMiddleware)
      .get('/x', (c) => c.text('ok'))
      .request('http://localhost/x', { headers: { 'CF-Connecting-IP': '203.0.113.50' } }, env);

  it('enforces the binding verdict', async () => {
    const res = await hit({
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: { limit: async () => ({ success: false }) },
    });
    expect(res.status).toBe(429);
  });

  it('falls back to the isolate limiter when the binding throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await hit({
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: {
        limit: async () => {
          throw new Error('binding down');
        },
      },
    });
    expect(res.status).toBe(200);
    warn.mockRestore();
  });
});
