// @vitest-environment node

import {
  MAX_GRPC_PROXY_BODY_BYTES,
  MAX_GRPC_REFLECTION_BODY_BYTES,
} from '@shared/protocol/grpc-schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { MAX_GRPC_WEB_BODY_BYTES } from '../handlers/grpc-web';
import app from '../index';

function makeApiRequest(headers: Record<string, string> = {}, env: Record<string, string> = {}) {
  return app.request(
    '/api/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ method: 'GET', url: 'https://example.com/api' }),
    },
    env
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { MINIFLARE?: unknown }).MINIFLARE;
});

describe('worker api middleware', () => {
  it('serves public feature flags in production without proxy credentials', async () => {
    const res = await app.request('/api/feature-flags', {}, { ENVIRONMENT: 'production' });
    expect(res.status).toBe(200);
  });

  it('fails closed outside development when proxy auth is not configured', async () => {
    const res = await makeApiRequest({}, { ENVIRONMENT: 'production' });
    expect(res.status).toBe(503);
  });

  it('accepts matching proxy token outside development', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', { status: 200, statusText: 'OK' }))
    );

    const res = await makeApiRequest(
      { 'X-Restura-Proxy-Token': 'test-proxy-token-0123456789-abcdefghij' },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );

    expect(res.status).toBe(200);
  });

  it('rejects mismatched proxy token outside development', async () => {
    const res = await makeApiRequest(
      { 'X-Restura-Proxy-Token': 'wrong-token' },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );

    expect(res.status).toBe(401);
  });

  it('/api/grpc-web is not public: 503 unconfigured, 401 bad token', async () => {
    const post = (headers: Record<string, string>, env: Partial<Env>) =>
      app.request(
        '/api/grpc-web',
        { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' },
        env
      );
    expect((await post({}, { ENVIRONMENT: 'production' })).status).toBe(503);
    const bad = await post(
      { 'X-Restura-Proxy-Token': 'nope' },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(bad.status).toBe(401);
    const none = await post(
      {},
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(none.status).toBe(401);
  });

  it('/api/grpc-web caps an unsized (streamed) body before the handler parses it', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Bounded producer: well past the cap, but never infinite.
        if (sent++ > MAX_GRPC_WEB_BODY_BYTES / chunk.length + 1) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const res = await app.request(
      '/api/grpc-web',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Restura-Proxy-Token': 'test-proxy-token-0123456789-abcdefghij',
        },
        body,
        duplex: 'half',
      } as RequestInit,
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(res.status).toBe(413);
  });

  it.each([
    ['/api/grpc', MAX_GRPC_PROXY_BODY_BYTES],
    ['/api/grpc/reflection', MAX_GRPC_REFLECTION_BODY_BYTES],
  ])('%s caps an unsized (streamed) body before the handler parses it', async (path, cap) => {
    const chunk = new Uint8Array(256 * 1024).fill(0x61);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > cap / chunk.length + 1) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const res = await app.request(
      path,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Restura-Proxy-Token': 'test-proxy-token-0123456789-abcdefghij',
        },
        body,
        duplex: 'half',
      } as RequestInit,
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(res.status).toBe(413);
  });

  it('allows configured preview origins and denies other origins', async () => {
    const allowed = await app.request(
      '/api/proxy',
      { method: 'OPTIONS', headers: { Origin: 'https://feature.restura.pages.dev' } },
      { ENVIRONMENT: 'preview', ALLOWED_ORIGIN: 'https://*.restura.pages.dev' }
    );
    const denied = await app.request(
      '/api/proxy',
      { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } },
      { ENVIRONMENT: 'preview', ALLOWED_ORIGIN: 'https://*.restura.pages.dev' }
    );

    expect(allowed.headers.get('access-control-allow-origin')).toBe(
      'https://feature.restura.pages.dev'
    );
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('proxyAuthMiddleware', () => {
  it('returns 503 when ENVIRONMENT=development but Miniflare is not running and no token configured', async () => {
    const env: Env = { ENVIRONMENT: 'development' };
    const res = await app.request(
      '/api/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'GET', url: 'https://example.com' }),
      },
      env
    );
    expect(res.status).toBe(503);
  });

  it('skips auth when DEV_BYPASS_AUTH binding is true and ENVIRONMENT=development', async () => {
    const env: Env = { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' };
    const res = await app.request(
      '/api/proxy',
      {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:5173' },
      },
      env
    );
    // OPTIONS should pass CORS preflight; auth middleware should not block.
    expect([200, 204]).toContain(res.status);
  });

  it('rejects DEV_BYPASS_AUTH=true in non-development environment', async () => {
    const env: Env = { ENVIRONMENT: 'production', DEV_BYPASS_AUTH: 'true' };
    const res = await app.request(
      '/api/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'GET', url: 'https://example.com' }),
      },
      env
    );
    expect(res.status).toBe(503); // or 401 — bypass MUST NOT apply
  });

  // Critical bypass-rejection: a preview deploy that inherited
  // ENVIRONMENT=development (no Miniflare, no explicit DEV_BYPASS_AUTH binding)
  // MUST still require the configured proxy token. If isLocalDevBypass were
  // ever loosened to "ENVIRONMENT === 'development'" alone, this test fails.
  it('still requires the proxy token in ENVIRONMENT=development without Miniflare or DEV_BYPASS_AUTH', async () => {
    const env: Env = {
      ENVIRONMENT: 'development',
      WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij',
    };
    const res = await app.request(
      '/api/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'GET', url: 'https://example.com' }),
      },
      env
    );
    // No token header sent — auth middleware MUST reject (401), not bypass.
    expect(res.status).toBe(401);
  });
});

describe('Miniflare detection', () => {
  afterEach(() => {
    delete (globalThis as { MINIFLARE?: unknown }).MINIFLARE;
  });

  it('skips auth when running under Miniflare even without DEV_BYPASS_AUTH', async () => {
    (globalThis as { MINIFLARE?: unknown }).MINIFLARE = true;
    const env: Env = { ENVIRONMENT: 'development' };
    const res = await app.request(
      '/api/proxy',
      {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:5173' },
      },
      env
    );
    expect([200, 204]).toContain(res.status);
  });
});

// Closed-by-default CORS fallback. The earlier implementation echoed the
// request Origin back when ALLOWED_ORIGIN was unset, effectively opening
// CORS to any caller. Pin the new behaviour so a future refactor can't
// silently re-introduce the regression.
describe('CORS closed-by-default when ALLOWED_ORIGIN is unset', () => {
  it('does not echo the request Origin in production without ALLOWED_ORIGIN', async () => {
    const res = await app.request(
      '/api/proxy',
      { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('still allows local-dev origins under ENVIRONMENT=development + DEV_BYPASS_AUTH=true', async () => {
    const res = await app.request(
      '/api/proxy',
      { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173' } },
      { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' }
    );
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
  });

  it('exposes the streaming Set-Cookie side channel to an allowed cross-origin SPA (#855)', async () => {
    const res = await app.request(
      '/api/feature-flags',
      { method: 'GET', headers: { Origin: 'http://localhost:5173' } },
      { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' }
    );
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(res.headers.get('access-control-expose-headers')?.toLowerCase()).toContain(
      'x-restura-set-cookies'
    );
  });

  it('exposes the streamed-reply marker, real status and withheld headers (#885)', async () => {
    const res = await app.request(
      '/api/feature-flags',
      { method: 'GET', headers: { Origin: 'http://localhost:5173' } },
      { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' }
    );
    const exposed = res.headers.get('access-control-expose-headers')?.toLowerCase() ?? '';
    for (const h of [
      'x-restura-proxy',
      'x-restura-proxy-stream',
      'x-restura-max-response-bytes',
      'x-restura-upstream-status',
      'x-restura-upstream-status-text',
      'x-restura-upstream-headers',
    ]) {
      expect(exposed).toContain(h);
    }
  });
});

// Smoke-test the new /health endpoint. Was added alongside the Docker
// self-hosting work and must answer 200 + JSON unauthenticated.
describe('proxy capability header (#885)', () => {
  it('is stamped on the proxy’s own auth rejection and on validation errors', async () => {
    const unauth = await app.request(
      '/api/proxy',
      { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } },
      { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: 'test-proxy-token-0123456789-abcdefghij' }
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('x-restura-proxy')).toBe('1');

    const invalid = await app.request(
      '/api/proxy',
      { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } },
      { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' }
    );
    expect(invalid.status).toBeGreaterThanOrEqual(400);
    expect(invalid.headers.get('x-restura-proxy')).toBe('1');
  });
});

describe('health probes', () => {
  it('returns 200 JSON for /health without auth', async () => {
    const res = await app.request('/health', { method: 'GET' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string };
    expect(body.status).toBe('ok');
  });

  it('returns 200 JSON for /ready without auth', async () => {
    const res = await app.request('/ready', { method: 'GET' });
    expect(res.status).toBe(200);
  });
});

describe('unknown API routes', () => {
  it('answer a JSON 404 on the Cloudflare entry like the Node entry does', async () => {
    const res = await app.request(
      '/api/does-not-exist',
      {},
      {
        ENVIRONMENT: 'development',
        DEV_BYPASS_AUTH: 'true',
      }
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchInlineSnapshot(`
      {
        "error": "Not Found",
      }
    `);
  });
});
