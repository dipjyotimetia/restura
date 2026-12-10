// @vitest-environment node
import { SHARE_TOMBSTONE_MS } from '@shared/share';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { createShareRoutes, resetShareCreateLimiter } from '../handlers/share';
import { rateLimitMiddleware, resetRateLimiter } from '../middleware/rateLimiter';
import { MemoryShareStore } from '../shared/share-store';

const ID = 'AAAAAAAAAAAAAAAAAAAAAAAA';
const goodEnvelope = { v: 1, alg: 'A256GCM', iv: 'AAAAAAAAAAAAAAAA', ct: 'A'.repeat(32) };

function appWith(store: MemoryShareStore | undefined, enabled = true) {
  const routes = createShareRoutes(
    () => store,
    () => enabled
  );
  const app = new Hono<{ Bindings: Env }>();
  app.post('/api/share', routes.create);
  app.get('/api/share/:id', routes.read);
  app.delete('/api/share/:id', routes.remove);
  return app;
}

const post = (app: Hono<{ Bindings: Env }>, body: unknown, ip = '198.51.100.1') =>
  app.request(
    '/api/share',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
      body: JSON.stringify(body),
    },
    {}
  );

beforeEach(() => {
  resetShareCreateLimiter();
  resetRateLimiter();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('share routes', () => {
  it('refuses an envelope whose ciphertext is over the cap with 413', async () => {
    const app = appWith(new MemoryShareStore());
    // ~1.1 MB of ciphertext, under the 1.5 MB request cap.
    const ct = 'A'.repeat(1_450_000);
    const res = await post(app, { envelope: { ...goodEnvelope, ct }, ttl: '1d' });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Shared collection is too large' });
  });

  it('refuses a plaintext body that is not an envelope', async () => {
    const app = appWith(new MemoryShareStore());
    const res = await post(app, { envelope: { name: 'plain collection' }, ttl: '1d' });
    expect(res.status).toBe(400);
  });

  it('answers Retry-After from the oldest create in the window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    const app = appWith(new MemoryShareStore());
    for (let i = 0; i < 10; i++) {
      expect((await post(app, { envelope: goodEnvelope, ttl: '1d' })).status).toBe(201);
    }
    vi.setSystemTime(new Date('2026-06-01T00:30:00Z'));
    const limited = await post(app, { envelope: goodEnvelope, ttl: '1d' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe(String(30 * 60));
    // Another principal has its own budget.
    expect((await post(app, { envelope: goodEnvelope, ttl: '1d' }, '198.51.100.2')).status).toBe(
      201
    );
  });

  it('deletes a share once its tombstone window has passed, and answers 410 once more', async () => {
    const store = new MemoryShareStore();
    const app = appWith(store);
    await store.put(ID, '{}', {
      size: 2,
      createdAt: new Date(0).toISOString(),
      expiresAt: new Date(Date.now() - SHARE_TOMBSTONE_MS - 1000).toISOString(),
      deleteTokenHash: '0'.repeat(64),
    });
    const res = await app.request(`/api/share/${ID}`, {}, {});
    expect(res.status).toBe(410);
    expect(await store.get(ID)).toBeNull();
    expect((await app.request(`/api/share/${ID}`, {}, {})).status).toBe(404);
  });

  it('serves a live share with no-store, nosniff JSON', async () => {
    const store = new MemoryShareStore();
    await store.put(ID, '{"v":1}', {
      size: 7,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      deleteTokenHash: '0'.repeat(64),
    });
    const res = await appWith(store).request(`/api/share/${ID}`, {}, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.text()).toBe('{"v":1}');
  });

  describe('remove', () => {
    const del = (app: Hono<{ Bindings: Env }>, id: string, token?: string) =>
      app.request(
        `/api/share/${id}`,
        { method: 'DELETE', headers: token ? { 'X-Restura-Delete-Token': token } : {} },
        {}
      );

    it('answers 501 when sharing is off or unconfigured', async () => {
      expect((await del(appWith(new MemoryShareStore(), false), ID, 't')).status).toBe(501);
      expect((await del(appWith(undefined), ID, 't')).status).toBe(501);
    });

    it('requires the delete token header', async () => {
      const res = await del(appWith(new MemoryShareStore()), ID);
      expect(res.status).toBe(401);
    });

    it('answers 404 for malformed and unknown ids', async () => {
      const app = appWith(new MemoryShareStore());
      expect((await del(app, 'short', 't')).status).toBe(404);
      const unknown = await del(app, ID, 't');
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toMatchObject({ code: 'not-found' });
    });
  });
});

describe('rate limit middleware modes', () => {
  const appFor = () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use('*', rateLimitMiddleware);
    app.get('/api/x', (c) => c.text('ok'));
    return app;
  };

  it('warns once and falls back to the isolate limiter when the binding is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = appFor();
    const env = { RATE_LIMITER: 'binding-shadow' } as unknown as Env;
    expect((await app.request('/api/x', {}, env)).status).toBe(200);
    expect((await app.request('/api/x', {}, env)).status).toBe(200);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('is missing'))).toHaveLength(1);
  });

  it('shadow mode consults the binding but enforces the isolate limiter', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const app = appFor();
    const env = {
      RATE_LIMITER: 'binding-shadow',
      RATE_LIMITER_BINDING: { limit },
    } as unknown as Env;
    const res = await app.request('/api/x', { headers: { 'CF-Connecting-IP': '192.0.2.9' } }, env);
    expect(res.status).toBe(200);
    expect(limit).toHaveBeenCalled();
    // A new binding handle replaces the cached limiter.
    const other = vi.fn(async () => ({ success: true }));
    await app.request('/api/x', { headers: { 'CF-Connecting-IP': '192.0.2.9' } }, {
      ...env,
      RATE_LIMITER_BINDING: { limit: other },
    } as unknown as Env);
    expect(other).toHaveBeenCalled();
  });

  it('enforcing mode falls back to the isolate limiter when the binding throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = appFor();
    const env = {
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: {
        limit: async () => {
          throw 'opaque';
        },
      },
    } as unknown as Env;
    expect((await app.request('/api/x', {}, env)).status).toBe(200);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed (unknown)'));
  });

  it('meters the bucket sync route with its own budget', async () => {
    const app = new Hono<{ Bindings: Env }>();
    app.use('*', rateLimitMiddleware);
    app.post('/api/sync/s3', (c) => c.text('ok'));
    const env = {
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: { limit: async () => ({ success: false }) },
    } as unknown as Env;
    // The binding would refuse, but the sync route never consults it.
    const res = await app.request('/api/sync/s3', { method: 'POST' }, env);
    expect(res.status).toBe(200);
  });
});
