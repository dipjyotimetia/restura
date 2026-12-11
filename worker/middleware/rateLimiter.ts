/**
 * Rate-limit middleware switch (Gap #3). Defaults to the per-isolate Map
 * limiter for backwards-compatibility; switches to the Cloudflare Rate
 * Limiting binding (colo-distributed, free, sub-ms) when `RATE_LIMITER` is
 * set in wrangler.jsonc / .dev.vars.
 *
 * Shadow mode lets us compare binding decisions against the legacy limiter
 * before flipping enforcement in production.
 */

import { buildBucketKey, createIsolateRateLimiter } from '@shared/protocol/rate-limiter';
import type { Context, MiddlewareHandler, Next } from 'hono';
import type { Env, RateLimitBindingLike } from '../env';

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
 * The address the nearest trusted proxy saw: the LAST `X-Forwarded-For`
 * entry. Proxies append the peer they received the request from, so earlier
 * entries are client-supplied and could pick a fresh bucket per request.
 */
export function lastForwardedFor(header: string | undefined): string | undefined {
  const entries = header?.split(',') ?? [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]?.trim();
    if (entry) return entry;
  }
  return undefined;
}

/**
 * Self-host (Node) only: pin the rate-limit client address to the socket peer
 * unless the operator runs a trusted reverse proxy (`TRUST_PROXY=true`).
 * Nothing strips `CF-Connecting-IP` / `True-Client-IP` on Node, so trusting
 * them by default lets a client choose a fresh bucket per request.
 *
 * With `TRUST_PROXY=true`, `CF-Connecting-IP` / `True-Client-IP` still win
 * (read by `buildBucketKey`). Without them the key is the last
 * `X-Forwarded-For` entry (what nginx, Caddy, Traefik and most ingresses
 * append by default), then the socket peer — never the User-Agent hash.
 */
export function socketClientIpMiddleware(
  remoteAddress: (c: Context) => string | undefined,
  trustProxy: boolean
): MiddlewareHandler {
  return async (c, next) => {
    const peer = remoteAddress(c);
    // 'no-peer-address' is never loopback, so the dev bypass fails closed.
    c.set('peerAddress', peer ?? 'no-peer-address');
    if (!trustProxy) {
      // Fail closed: with no peer address (socket already gone) a forgeable
      // header must still not pick the bucket, so pin a fixed sentinel.
      c.set('clientIp', peer ?? 'no-peer-address');
    } else if (!c.req.header('CF-Connecting-IP') && !c.req.header('True-Client-IP')) {
      const forwarded = lastForwardedFor(c.req.header('X-Forwarded-For')) ?? peer;
      if (forwarded) c.set('clientIp', forwarded);
    }
    await next();
  };
}

const isolateLimiter = createIsolateRateLimiter();

/** The proxy's per-client budget (wrangler.jsonc `RATE_LIMITER_BINDING`, isolate fallback). */
export const PROXY_RATE_LIMIT_PER_MINUTE = 100;

/**
 * Bucket sync (`POST /api/sync/s3`, ADR 0047) gets its own budget: one sync
 * makes a few dozen small signed calls (manifest, chunks, conditional writes),
 * so sharing the proxy's 100/min would stall a larger collection. Per client
 * (same `buildBucketKey`). On Cloudflare it is metered by
 * `SYNC_RATE_LIMITER_BINDING` (colo-distributed, configured at this limit in
 * wrangler.jsonc) when bound, else per isolate; per process on self-host.
 */
export const SYNC_RATE_LIMIT_PER_MINUTE = 600;
const SYNC_RATE_LIMITED_PATH = '/api/sync/s3';
const syncLimiter = createIsolateRateLimiter(SYNC_RATE_LIMIT_PER_MINUTE, 60_000);

/**
 * Routes that make an outbound request to a caller-chosen upstream. The hosted
 * proxy token is public (finding #3), so these share one global budget
 * (`GLOBAL_RATE_LIMITER_BINDING`) on top of the per-client limits: rotating
 * client addresses cannot turn the Worker into unbounded Cloudflare egress.
 */
export const OUTBOUND_API_PATHS: ReadonlySet<string> = new Set([
  '/api/proxy',
  '/api/import/fetch',
  '/api/sync/s3',
  '/api/grpc',
  '/api/grpc/reflection',
  '/api/grpc-web',
  '/api/mcp',
  '/api/mcp/terminate',
  '/api/ws-ticket',
  '/api/ws',
]);
/** One shared key: the global budget is deliberately not per client. */
export const GLOBAL_RATE_LIMIT_KEY = 'global:outbound';

export function resetRateLimiter(): void {
  isolateLimiter.reset();
  syncLimiter.reset();
}

type RateLimiterMode = NonNullable<Env['RATE_LIMITER']>;
type IsolateLimiter = ReturnType<typeof createIsolateRateLimiter>;

let warnedMissingBinding = false;

/**
 * Meter one request against a per-client budget: the Cloudflare binding when
 * the mode and binding allow it, else the per-isolate limiter. A binding
 * outage never takes /api down or leaves it unmetered: on error the isolate
 * limiter decides. Shadow mode asks the binding, logs a deny, and enforces
 * the isolate verdict.
 */
async function meterPerClient(
  c: Context<{ Bindings: Env }>,
  next: Next,
  mode: RateLimiterMode,
  binding: RateLimitBindingLike | undefined,
  fallback: IsolateLimiter,
  limitPerMinute: number
): Promise<Response | undefined> {
  if (mode === 'binding' && binding) {
    let allowed: boolean;
    try {
      allowed = (await binding.limit({ key: buildBucketKey(c) })).success;
    } catch (err) {
      console.warn(
        `[ratelimit] rate-limit binding limit() failed (${err instanceof Error ? err.message : 'unknown'}) — falling back to isolate limiter`
      );
      return (await fallback.middleware(c, next)) as Response | undefined;
    }
    if (!allowed) {
      return c.json(
        { error: `Rate limit exceeded. Maximum ${limitPerMinute} requests per minute.` },
        429,
        { 'Retry-After': '60' }
      );
    }
    await next();
    return undefined;
  }
  if (mode === 'binding-shadow' && binding) {
    try {
      const { success } = await binding.limit({ key: buildBucketKey(c) });
      // Single-line JSON for `wrangler tail`. No bucket key: it carries the
      // client address and the Access subject, which stay out of logs.
      if (!success) console.log(JSON.stringify({ kind: 'ratelimit.shadow-deny', ts: Date.now() }));
    } catch {
      /* shadow only: the isolate limiter below still decides */
    }
  }
  return (await fallback.middleware(c, next)) as Response | undefined;
}

/**
 * True when the shared outbound budget is spent. Only with a binding mode and
 * `GLOBAL_RATE_LIMITER_BINDING`; fails open on a binding error, because the
 * per-client limiters have already run and still bound each caller.
 */
async function outboundQuotaExceeded(
  c: Context<{ Bindings: Env }>,
  mode: RateLimiterMode
): Promise<boolean> {
  const binding = c.env?.GLOBAL_RATE_LIMITER_BINDING;
  if (!binding || mode === 'map' || !OUTBOUND_API_PATHS.has(c.req.path)) return false;
  let success: boolean;
  try {
    success = (await binding.limit({ key: GLOBAL_RATE_LIMIT_KEY })).success;
  } catch (err) {
    console.warn(
      `[ratelimit] GLOBAL_RATE_LIMITER_BINDING.limit() failed (${err instanceof Error ? err.message : 'unknown'}) — global quota not applied`
    );
    return false;
  }
  if (success) return false;
  const shadow = mode === 'binding-shadow';
  console.log(JSON.stringify({ kind: 'ratelimit.global-deny', shadow, ts: Date.now() }));
  return !shadow;
}

export async function rateLimitMiddleware(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | void> {
  const mode: RateLimiterMode = c.env?.RATE_LIMITER ?? 'map';
  const binding = c.env?.RATE_LIMITER_BINDING;

  if ((mode === 'binding' || mode === 'binding-shadow') && !binding && !warnedMissingBinding) {
    console.warn(
      `[ratelimit] RATE_LIMITER='${mode}' but RATE_LIMITER_BINDING is missing — falling back to isolate limiter`
    );
    warnedMissingBinding = true;
  }

  // The global budget is checked only after the caller's own limit passed,
  // so one client hammering past its per-client limit cannot spend it.
  let globalDenied = false;
  const nextUnlessGlobalDenied: Next = async () => {
    if (await outboundQuotaExceeded(c, mode)) {
      globalDenied = true;
      return;
    }
    await next();
  };

  const isSync = c.req.path === SYNC_RATE_LIMITED_PATH;
  const result = await meterPerClient(
    c,
    nextUnlessGlobalDenied,
    mode,
    isSync ? c.env?.SYNC_RATE_LIMITER_BINDING : binding,
    isSync ? syncLimiter : isolateLimiter,
    isSync ? SYNC_RATE_LIMIT_PER_MINUTE : PROXY_RATE_LIMIT_PER_MINUTE
  );
  if (globalDenied) {
    return c.json(
      { error: 'This server has reached its outbound request quota. Try again in a minute.' },
      429,
      { 'Retry-After': '60' }
    );
  }
  return result;
}
