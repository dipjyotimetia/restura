/**
 * Helpers for errors that a client library wraps in `cause` / `AggregateError`
 * chains (`@platformatic/kafka` nests a refused dial or a failed SASL token
 * two or three levels deep), so the reason a user can act on is not lost.
 */

/** How deep the `cause` / `errors` chain is searched. */
const MAX_DEPTH = 6;

function nestedErrors(err: Error): unknown[] {
  return [err.cause, ...(err instanceof AggregateError ? err.errors : [])];
}

/** The first error in the chain (depth first) that `match` accepts. */
export function findInErrorChain<T extends Error>(
  err: unknown,
  match: (candidate: Error) => candidate is T,
  depth = 0
): T | undefined {
  if (!(err instanceof Error)) return undefined;
  if (match(err)) return err;
  if (depth >= MAX_DEPTH) return undefined;
  for (const inner of nestedErrors(err)) {
    const found = findInErrorChain(inner, match, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** The innermost error along the first branch of the chain. */
function innermostError(err: Error, depth = 0): Error {
  const inner = nestedErrors(err).find((candidate) => candidate instanceof Error);
  return inner instanceof Error && depth < MAX_DEPTH ? innermostError(inner, depth + 1) : err;
}

/**
 * The error's message, followed by its innermost cause when that says
 * something the outer message does not (`Cannot connect to any broker.
 * Broker login 'x' could not load AWS credentials …`).
 */
export function messageWithRootCause(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const root = innermostError(err);
  if (root === err || root.message === '' || err.message.includes(root.message)) {
    return err.message;
  }
  return `${err.message} ${root.message}`;
}
