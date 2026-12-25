import { messageWithRootCause } from './error-chain';

/** How the shared cores word a failure to reach the upstream. */
const PREFIX = 'Proxy request failed: ';

/**
 * The reason an upstream call failed. Fetch wraps the useful part in `cause`
 * (`fetch failed` ← `connect ECONNREFUSED 127.0.0.1:1`), and some stream errors
 * carry only a code, so fall back to that rather than an empty reason.
 */
function failureReason(err: unknown): string {
  if (!(err instanceof Error)) return 'Proxy request failed';
  const message = messageWithRootCause(err).trim();
  if (message !== '') return message;
  const { code } = err as { code?: unknown };
  return typeof code === 'string' && code !== '' ? code : err.name;
}

/** `status` is that of an answer whose body then failed: say so, and that it had begun. */
export function transportFailure(err: unknown, status?: number): string {
  if (status !== undefined) {
    return `The server answered ${status}, but its body could not be read: ${failureReason(err)}`;
  }
  return `${PREFIX}${failureReason(err)}`;
}

/**
 * The same message for a client that sends directly (the desktop app), where
 * naming a proxy that isn't there sends people looking in the wrong place.
 */
export function withoutProxyWording(message: string): string {
  if (!message.startsWith(PREFIX)) return message;
  return message.slice(PREFIX.length).replace(/^Request failed: /, '');
}
