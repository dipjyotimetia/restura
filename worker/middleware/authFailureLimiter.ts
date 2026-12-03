/**
 * Failed proxy-auth throttle. `proxyAuthMiddleware` runs before the main rate
 * limiter, so a client hammering `/api/*` with bad credentials was never
 * counted. This small per-isolate limiter counts 401s from proxy auth against
 * the client IP and answers 429 once an IP is over budget, before the
 * credential is even compared. Successful auth never touches it.
 *
 * Keyed by `buildBucketKey` while no principal is set (`${ip}|anon`), so it
 * follows the same IP rules as ADR 0042: the socket peer on self-host Node
 * unless TRUST_PROXY, CF-Connecting-IP on Workers.
 */
import { buildBucketKey } from '@shared/protocol/rate-limiter';
import type { Context } from 'hono';

export const MAX_AUTH_FAILURES = 10;
export const AUTH_FAILURE_WINDOW_MS = 60_000;
const PRUNE_INTERVAL_MS = 5_000;

const failures = new Map<string, number[]>();
let lastPrune = 0;

function recent(key: string, now: number): number[] {
  const cutoff = now - AUTH_FAILURE_WINDOW_MS;
  return (failures.get(key) ?? []).filter((t) => t > cutoff);
}

function prune(now: number): void {
  if (now - lastPrune <= PRUNE_INTERVAL_MS) return;
  lastPrune = now;
  for (const key of failures.keys()) {
    const live = recent(key, now);
    if (live.length === 0) failures.delete(key);
    else failures.set(key, live);
  }
}

/** True when this client IP has used up its failed-auth budget. */
export function isAuthFailureBlocked(c: Context): boolean {
  const now = Date.now();
  prune(now);
  return recent(buildBucketKey(c), now).length >= MAX_AUTH_FAILURES;
}

/** Count one failed proxy-auth attempt against the client IP. */
export function recordAuthFailure(c: Context): void {
  const now = Date.now();
  const key = buildBucketKey(c);
  const live = recent(key, now);
  live.push(now);
  failures.set(key, live);
}

export function resetAuthFailureLimiter(): void {
  failures.clear();
  lastPrune = 0;
}
