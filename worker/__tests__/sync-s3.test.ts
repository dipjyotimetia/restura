// @vitest-environment node
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NodeGuardedFetch } from '../adapters';
import { createApp } from '../app';
import type { Env } from '../env';
import { resetRateLimiter, socketClientIpMiddleware } from '../middleware/rateLimiter';

const flagState = vi.hoisted(() => ({ syncOn: true }));
vi.mock('../handlers/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../handlers/feature-flags')>();
  return {
    ...actual,
    isFeatureFlagOn: (name: string) =>
      name === 'collections.sync' ? flagState.syncOn : actual.isFeatureFlagOn(name),
  };
});

const TOKEN = 'test-proxy-token-0123456789-abcdefghij';
const ENV = { WORKER_PROXY_TOKEN: TOKEN };
/** One client address, so the rate-limit bucket is stable across requests. */
const CLIENT = { 'CF-Connecting-IP': '203.0.113.50' };

function appWith(reply: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit; options: unknown }> = [];
  const nodeFetch: NodeGuardedFetch = async (url, init, options) => {
    calls.push({ url, init, options });
    return reply(url, init);
  };
  const app = createApp({
    tcpProxy: {} as never,
    websocketHandler: async (c) => c.text('x'),
    nodeFetch,
  });
  return { app, calls };
}

const base = {
  location: {
    endpoint: 'https://s3.us-east-1.amazonaws.com',
    region: 'us-east-1',
    bucket: 'team-bucket',
    addressing: 'virtual',
  },
  credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'TOPSECRETKEY' },
};

function post(
  app: ReturnType<typeof appWith>['app'],
  body: unknown,
  env: Record<string, string> = ENV
) {
  return app.request(
    '/api/sync/s3',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-restura-proxy-token': TOKEN, ...CLIENT },
      body: JSON.stringify(body),
    },
    env
  );
}

describe('POST /api/sync/s3', () => {
  it('signs a conditional PUT server-side and returns status + ETag', async () => {
    const { app, calls } = appWith(
      () => new Response(null, { status: 200, headers: { etag: '"e1"' } })
    );
    const res = await post(app, {
      ...base,
      op: 'put',
      key: 'p/collections/c/manifest.json',
      ifMatch: '"e0"',
      contentType: 'application/json',
      body: 'e30',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 200, etag: '"e1"' });
    expect(calls[0]?.url).toBe(
      'https://team-bucket.s3.us-east-1.amazonaws.com/p/collections/c/manifest.json'
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['if-match']).toBe('"e0"');
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//);
    expect(calls[0]?.init.redirect).toBe('manual');
    expect(calls[0]?.options).toEqual({ allowLocalhost: false, allowPrivateIPs: false });
  });

  it('passes 412 through as data for the client to map to a conflict', async () => {
    const { app } = appWith(() => new Response('', { status: 412 }));
    const res = await post(app, { ...base, op: 'put', key: 'k', ifNoneMatch: '*', body: 'AA' });
    expect(await res.json()).toEqual({ status: 412 });
  });

  it('refuses metadata, private and malformed endpoints without calling upstream', async () => {
    const { app, calls } = appWith(() => new Response(''));
    for (const endpoint of ['http://169.254.169.254', 'http://10.1.2.3:9000', 'https://x.test/p']) {
      const res = await post(app, {
        ...base,
        location: { ...base.location, endpoint, addressing: 'path' },
        op: 'get',
        key: 'k',
      });
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).not.toContain('TOPSECRETKEY');
    }
    expect(calls).toHaveLength(0);
  });

  it('allows private endpoints on self-host with ALLOW_PRIVATE_IPS=true', async () => {
    const { app, calls } = appWith(() => new Response('', { status: 404 }));
    const res = await post(
      app,
      {
        ...base,
        location: { ...base.location, endpoint: 'http://10.1.2.3:9000', addressing: 'path' },
        op: 'get',
        key: 'k',
      },
      { ...ENV, ALLOW_PRIVATE_IPS: 'true' }
    );
    expect(await res.json()).toEqual({ status: 404 });
    expect(calls[0]?.url).toBe('http://10.1.2.3:9000/team-bucket/k');
  });

  it('returns 501 without calling upstream when the collections.sync flag is off', async () => {
    const { app, calls } = appWith(() => new Response(''));
    flagState.syncOn = false;
    try {
      const res = await post(app, { ...base, op: 'get', key: 'k' });
      expect(res.status).toBe(501);
    } finally {
      flagState.syncOn = true;
    }
    expect(calls).toHaveLength(0);
  });

  it('accepts only the restricted op set and shape', async () => {
    const { app, calls } = appWith(() => new Response(''));
    for (const body of [
      { ...base, op: 'post', key: 'k' },
      { ...base, op: 'get', key: 'k', headers: { authorization: 'x' } },
      { ...base, op: 'get', key: '' },
      { ...base, op: 'get', key: 'k', body: 'AA' },
      { ...base, op: 'list', key: 'k' },
    ]) {
      expect((await post(app, body)).status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('hides upstream failures behind a generic message', async () => {
    const { app } = appWith(() => {
      throw new Error('connect failed https://team-bucket...?X-Amz-Signature=abc TOPSECRETKEY');
    });
    const res = await post(app, { ...base, op: 'get', key: 'k' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Could not reach the bucket endpoint.' });
  });
});

describe('POST /api/sync/s3 rate limit (own bucket, ADR 0047)', () => {
  beforeEach(() => resetRateLimiter());
  const getBody = { ...base, op: 'get', key: 'k' };
  type AnyApp = ReturnType<typeof appWith>['app'];

  /** The Worker app as Cloudflare runs it, and the self-host composition (node-entry). */
  const variants: Array<[string, () => AnyApp]> = [
    ['worker', () => appWith(() => new Response('', { status: 404 })).app],
    [
      'self-host',
      () => {
        const outer = new Hono<{ Bindings: Env }>();
        outer.use(
          '*',
          socketClientIpMiddleware(() => '198.51.100.9', false)
        );
        outer.route('/', appWith(() => new Response('', { status: 404 })).app);
        return outer as unknown as AnyApp;
      },
    ],
  ];

  it.each(variants)(
    '%s: allows 600 sync calls a minute, separate from the proxy budget',
    async (_name, make) => {
      const app = make();
      for (let i = 0; i < 600; i++) {
        const res = await post(app, getBody);
        expect(res.status).toBe(200);
      }
      const limited = await post(app, getBody);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(((await limited.json()) as { error: string }).error).toMatch(/600/);
      // The proxy's 100/min budget is untouched by sync traffic.
      const other = await app.request(
        '/api/import/fetch',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-restura-proxy-token': TOKEN,
            ...CLIENT,
          },
          body: JSON.stringify({ url: 'not a url' }),
        },
        ENV
      );
      expect(other.status).not.toBe(429);
    },
    60_000
  );
});
