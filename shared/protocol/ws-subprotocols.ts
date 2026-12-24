const HEADER = 'sec-websocket-protocol';

/**
 * Subprotocols of a handshake, taking in a `Sec-WebSocket-Protocol` row the user
 * put among the headers. The socket library writes that header from its
 * subprotocol list and refuses the server's answer when the list is empty, so
 * the row can't be sent as a plain header. Returns the headers without it.
 */
export function mergeWsSubprotocols(
  headers: Record<string, string>,
  protocols: readonly string[]
): { headers: Record<string, string>; protocols: string[] } {
  const rest: Record<string, string> = {};
  // A list may name a protocol once only (RFC 6455 §4.1).
  const merged = new Set(protocols);
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().toLowerCase() !== HEADER) {
      rest[name] = value;
      continue;
    }
    for (const item of value.split(',')) if (item.trim()) merged.add(item.trim());
  }
  return { headers: rest, protocols: [...merged] };
}
