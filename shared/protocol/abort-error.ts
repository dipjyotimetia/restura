/**
 * undici's failure for a CONNECT the proxy answered with anything but 200, found
 * on `err` itself or among its causes (`fetch` wraps it twice).
 */
export function findProxyRefusal(err: unknown): Error | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (/^Proxy response \(\d+\)/.test(current.message)) return current;
    current = current.cause;
  }
  return undefined;
}

/**
 * Whether `err` is a cancelled or timed-out request. undici also names a refused
 * proxy tunnel `AbortError`; that one is an answer (a wrong proxy password, a
 * blocked port) and must not be reported as a timeout.
 */
export function isAbortError(err: unknown): err is Error {
  return err instanceof Error && err.name === 'AbortError' && !findProxyRefusal(err);
}
