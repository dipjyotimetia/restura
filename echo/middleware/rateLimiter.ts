import {
  buildBucketKey,
  createIsolateRateLimiter,
  type RateLimitBinding,
} from '@shared/protocol/rate-limiter';
import type { Context, Next } from 'hono';
import type { EchoEnv } from '../index';

/**
 * A limit per visitor and minute. Cloudflare's binding counts across all copies
 * of the Worker in a location. The isolate limiter stands in without a binding
 * (tests), and when a call to it fails. Limits match `ratelimits` in wrangler.jsonc.
 */
function createLimiter(name: keyof EchoEnv & `${string}_LIMITER`, limit: number) {
  const fallback = createIsolateRateLimiter(limit);

  async function allows(c: Context<{ Bindings: EchoEnv }>): Promise<boolean> {
    const binding: RateLimitBinding | undefined = c.env?.[name];
    if (binding) {
      try {
        return (await binding.limit({ key: buildBucketKey(c) })).success;
      } catch (error) {
        console.warn(`[ratelimit] ${name} failed, using the isolate limiter`, error);
      }
    }
    let allowed = false;
    await fallback.middleware(c, async () => {
      allowed = true;
    });
    return allowed;
  }

  return { allows, limit, reset: fallback.reset };
}

const requests = createLimiter('REQUEST_LIMITER', 100);
// Long-polling needs about two requests for each event, so requests of a
// session get a larger budget. The Socket.IO route refuses an id it did not issue.
const polls = createLimiter('POLL_LIMITER', 600);
// Each new polling session holds a Durable Object, which Cloudflare meters by time.
const pollingSessions = createLimiter('POLLING_SESSION_LIMITER', 10);

export async function rateLimitMiddleware(
  c: Context<{ Bindings: EchoEnv }>,
  next: Next
): Promise<Response | undefined> {
  const isSocketIo = c.req.path === '/socket.io/';
  const hasSession = Boolean(c.req.query('sid'));
  const startsPolling = isSocketIo && !hasSession && c.req.query('transport') === 'polling';
  const limiters = [
    isSocketIo && hasSession ? polls : requests,
    ...(startsPolling ? [pollingSessions] : []),
  ];
  for (const limiter of limiters) {
    if (await limiter.allows(c)) continue;
    return c.json(
      { error: `Rate limit exceeded. Maximum ${limiter.limit} requests per minute.` },
      429,
      { 'Retry-After': '60' }
    );
  }
  await next();
  return undefined;
}

export function resetRateLimiter(): void {
  for (const limiter of [requests, polls, pollingSessions]) limiter.reset();
}
