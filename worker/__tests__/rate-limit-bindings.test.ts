// @vitest-environment node
/**
 * Cloudflare Rate Limiting bindings beyond the proxy's per-client one:
 *   - finding #15: `/api/sync/s3` is metered by SYNC_RATE_LIMITER_BINDING
 *     instead of the per-isolate limiter alone;
 *   - finding #3: one global budget (GLOBAL_RATE_LIMITER_BINDING) across the
 *     routes that make outbound requests, checked after the per-client limit.
 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import {
  GLOBAL_RATE_LIMIT_KEY,
  OUTBOUND_API_PATHS,
  rateLimitMiddleware,
  resetRateLimiter,
} from '../middleware/rateLimiter';

type Limit = (input: { key: string }) => Promise<{ success: boolean }>;
const binding = (success: boolean) => ({ limit: vi.fn<Limit>(async () => ({ success })) });
const throwing = () => ({
  limit: vi.fn<Limit>(async () => {
    throw new Error('binding down');
  }),
});

function hit(path: string, env: Env) {
  const app = new Hono<{ Bindings: Env }>();
  app.use('*', rateLimitMiddleware);
  app.all('*', (c) => c.text('ok'));
  return app.request(
    `https://api.restura.dev${path}`,
    { method: 'POST', headers: { 'CF-Connecting-IP': '203.0.113.50' } },
    env
  );
}

beforeEach(() => resetRateLimiter());
afterEach(() => vi.restoreAllMocks());

describe('/api/sync/s3 on the rate-limit binding (#15)', () => {
  it('enforces SYNC_RATE_LIMITER_BINDING, not the proxy binding', async () => {
    const proxy = binding(true);
    const sync = binding(false);
    const res = await hit('/api/sync/s3', {
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: proxy,
      SYNC_RATE_LIMITER_BINDING: sync,
    });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toMatch(/600/);
    expect(sync.limit).toHaveBeenCalledWith({ key: expect.stringContaining('203.0.113.50') });
    expect(proxy.limit).not.toHaveBeenCalled();
  });

  it('falls back to the isolate limiter when the sync binding throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await hit('/api/sync/s3', {
      RATE_LIMITER: 'binding',
      SYNC_RATE_LIMITER_BINDING: throwing(),
    });
    expect(res.status).toBe(200);
  });

  it('shadow mode asks the sync binding but enforces the isolate limiter', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const sync = binding(false);
    const env: Env = { RATE_LIMITER: 'binding-shadow', SYNC_RATE_LIMITER_BINDING: sync };
    expect((await hit('/api/sync/s3', env)).status).toBe(200);
    expect(sync.limit).toHaveBeenCalled();
  });
});

describe('global outbound budget (#3)', () => {
  it('refuses an outbound route with 429 once the shared budget is spent', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const global = binding(false);
    const res = await hit('/api/proxy', {
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: binding(true),
      GLOBAL_RATE_LIMITER_BINDING: global,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(((await res.json()) as { error: string }).error).toMatch(/outbound request quota/);
    // One shared key: rotating client addresses does not open new budgets.
    expect(global.limit).toHaveBeenCalledWith({ key: GLOBAL_RATE_LIMIT_KEY });
  });

  it.each([...OUTBOUND_API_PATHS])('meters %s', async (path) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const global = binding(false);
    const env: Env = { RATE_LIMITER: 'binding', GLOBAL_RATE_LIMITER_BINDING: global };
    expect((await hit(path, env)).status).toBe(429);
  });

  it('does not meter routes that make no outbound request', async () => {
    const global = binding(false);
    const env: Env = { RATE_LIMITER: 'binding', GLOBAL_RATE_LIMITER_BINDING: global };
    for (const path of ['/api/feature-flags', '/api/telemetry/error', '/api/share']) {
      expect((await hit(path, env)).status).toBe(200);
    }
    expect(global.limit).not.toHaveBeenCalled();
  });

  it('is not spent by a caller already over its own limit', async () => {
    const global = binding(true);
    const res = await hit('/api/proxy', {
      RATE_LIMITER: 'binding',
      RATE_LIMITER_BINDING: binding(false),
      GLOBAL_RATE_LIMITER_BINDING: global,
    });
    expect(res.status).toBe(429);
    expect(global.limit).not.toHaveBeenCalled();
  });

  it('fails open when the global binding throws (per-client limits still apply)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const env: Env = { RATE_LIMITER: 'binding', GLOBAL_RATE_LIMITER_BINDING: throwing() };
    expect((await hit('/api/proxy', env)).status).toBe(200);
  });

  it('only logs in shadow mode, and is ignored in map mode', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const shadow: Env = {
      RATE_LIMITER: 'binding-shadow',
      GLOBAL_RATE_LIMITER_BINDING: binding(false),
    };
    expect((await hit('/api/proxy', shadow)).status).toBe(200);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('ratelimit.global-deny'));

    const global = binding(false);
    expect((await hit('/api/proxy', { GLOBAL_RATE_LIMITER_BINDING: global })).status).toBe(200);
    expect(global.limit).not.toHaveBeenCalled();
  });
});
