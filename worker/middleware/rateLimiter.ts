/**
 * Rate-limit middleware switch (Gap #3). Defaults to the per-isolate Map
 * limiter for backwards-compatibility; switches to the Cloudflare Rate
 * Limiting binding (colo-distributed, free, sub-ms) when `RATE_LIMITER` is
 * set in wrangler.jsonc / .dev.vars.
 *
 * Shadow mode lets us compare binding decisions against the legacy limiter
 * before flipping enforcement in production.
 */

import {
  buildBucketKey,
  createBindingRateLimiter,
  createIsolateRateLimiter,
  type RateLimitBinding,
} from '@shared/protocol/rate-limiter';
import type { Context, MiddlewareHandler, Next } from 'hono';
import type { Env } from '../env';

declare module 'hono' {
  interface ContextVariableMap {
    /**
     * Raw TCP peer address, set only by the self-host Node entry (always, even
     * with TRUST_PROXY). Unset on Workers/Miniflare. Used by the dev-bypass
     * loopback check, which must not trust Host or forwarding headers.
     */
    peerAddress: string;
  }
}

/**
 * Self-host (Node) only: pin the rate-limit client address to the socket peer
 * unless the operator runs a trusted reverse proxy (`TRUST_PROXY=true`).
 * Nothing strips `CF-Connecting-IP` / `True-Client-IP` on Node, so trusting
 * them by default lets a client choose a fresh bucket per request.
 */
export function socketClientIpMiddleware(
  remoteAddress: (c: Context) => string | undefined,
  trustProxy: boolean
): MiddlewareHandler {
  return async (c, next) => {
    // 'no-peer-address' is never loopback, so the dev bypass fails closed.
    c.set('peerAddress', remoteAddress(c) ?? 'no-peer-address');
    if (!trustProxy) {
      // Fail closed: with no peer address (socket already gone) a forgeable
      // header must still not pick the bucket, so pin a fixed sentinel.
      c.set('clientIp', remoteAddress(c) ?? 'no-peer-address');
    }
    await next();
  };
}

const isolateLimiter = createIsolateRateLimiter();

/**
 * Bucket sync (`POST /api/sync/s3`, ADR 0047) gets its own budget: one sync
 * makes a few dozen small signed calls (manifest, chunks, conditional writes),
 * so sharing the proxy's 100/min would stall a larger collection. Per client
 * (same `buildBucketKey`), per isolate on Workers and per process on
 * self-host; the Cloudflare `RATE_LIMITER_BINDING`, configured at the proxy's
 * limit, never meters it.
 */
export const SYNC_RATE_LIMIT_PER_MINUTE = 600;
const SYNC_RATE_LIMITED_PATH = '/api/sync/s3';
const syncLimiter = createIsolateRateLimiter(SYNC_RATE_LIMIT_PER_MINUTE, 60_000);

export function resetRateLimiter(): void {
  isolateLimiter.reset();
  syncLimiter.reset();
}

// Per-isolate memoisation: the binding limiter is a thin closure over the
// binding handle, so we instantiate it once per (binding, mode) pair instead
// of per request.
let cachedBinding: RateLimitBinding | undefined;
let cachedEnforce: ReturnType<typeof createBindingRateLimiter> | null = null;
let cachedShadow: ReturnType<typeof createBindingRateLimiter> | null = null;
let warnedMissingBinding = false;

function getBindingLimiter(
  binding: RateLimitBinding,
  shadow: boolean
): ReturnType<typeof createBindingRateLimiter> {
  if (binding !== cachedBinding) {
    cachedBinding = binding;
    cachedEnforce = null;
    cachedShadow = null;
  }
  if (shadow) {
    cachedShadow ??= createBindingRateLimiter(binding, { shadow: true });
    return cachedShadow;
  }
  cachedEnforce ??= createBindingRateLimiter(binding);
  return cachedEnforce;
}

export async function rateLimitMiddleware(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | void> {
  if (c.req.path === SYNC_RATE_LIMITED_PATH) return syncLimiter.middleware(c, next);
  const mode = c.env.RATE_LIMITER ?? 'map';
  const binding = c.env.RATE_LIMITER_BINDING;

  if ((mode === 'binding' || mode === 'binding-shadow') && !binding && !warnedMissingBinding) {
    console.warn(
      `[ratelimit] RATE_LIMITER='${mode}' but RATE_LIMITER_BINDING is missing — falling back to isolate limiter`
    );
    warnedMissingBinding = true;
  }

  if (mode === 'binding' && binding) {
    // Enforce the colo-distributed verdict, but never let a binding outage
    // take /api down or unmetered: on error fall back to the isolate limiter.
    let allowed: boolean;
    try {
      allowed = (await binding.limit({ key: buildBucketKey(c) })).success;
    } catch (err) {
      console.warn(
        `[ratelimit] RATE_LIMITER_BINDING.limit() failed (${err instanceof Error ? err.message : 'unknown'}) — falling back to isolate limiter`
      );
      return isolateLimiter.middleware(c, next);
    }
    if (!allowed) {
      return c.json({ error: 'Rate limit exceeded. Maximum 100 requests per minute.' }, 429, {
        'Retry-After': '60',
      });
    }
    return next();
  }
  if (mode === 'binding-shadow' && binding) {
    await getBindingLimiter(binding, true).middleware(c, async () => undefined);
    return isolateLimiter.middleware(c, next);
  }
  return isolateLimiter.middleware(c, next);
}
