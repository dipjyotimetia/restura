/** What one visitor of this public server may use. Shared by the handlers. */

/** The largest request body a handler buffers. */
export const MAX_BODY_BYTES = 1_048_576;

/** The body as text, or null as soon as it is over the limit. Never buffers more than that. */
export async function readTextCapped(
  request: Request,
  maxBytes = MAX_BODY_BYTES
): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      // Not awaited: the runtime may settle it only once the client stops sending.
      reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** How many messages one open connection may send in a minute. */
export const MAX_MESSAGES_PER_MINUTE = 1_000;
const MINUTE_MS = 60_000;

/** Counts the messages of one connection. Returns false once it sends too many. */
export function createMessageBudget(limit = MAX_MESSAGES_PER_MINUTE): () => boolean {
  let windowStart = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart >= MINUTE_MS) {
      windowStart = now;
      count = 0;
    }
    count++;
    return count <= limit;
  };
}
