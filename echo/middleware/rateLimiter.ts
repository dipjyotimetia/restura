import { createIsolateRateLimiter } from '@shared/protocol/rate-limiter';
import type { Context, Next } from 'hono';

const requests = createIsolateRateLimiter();
// Long-polling needs about two requests for each event, so a session that has
// its id from us gets a budget of its own.
const socketIoPolls = createIsolateRateLimiter(600);

export function rateLimitMiddleware(
  c: Context,
  next: Next
): ReturnType<typeof requests.middleware> {
  const isPoll = c.req.path === '/socket.io/' && Boolean(c.req.query('sid'));
  return (isPoll ? socketIoPolls : requests).middleware(c, next);
}

export function resetRateLimiter(): void {
  requests.reset();
  socketIoPolls.reset();
}
