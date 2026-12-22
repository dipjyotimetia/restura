/**
 * Store-side shapes for per-message assertion scripts on streaming
 * connections (#931 WebSocket, #936 Socket.IO / MQTT / Kafka).
 *
 * Kept apart from the runner (`messageAssertions.ts`) so connection stores can
 * import these without pulling the QuickJS sandbox into their chunk.
 */

/** Outcome of the assertion script for one received message. */
export interface MessageAssertionResult {
  status: 'passed' | 'failed' | 'error';
  tests: Array<{ name: string; passed: boolean; error?: string }>;
  errors: string[];
}

/** Optional QuickJS script run against every received message. */
export interface MessageAssertionConfig {
  enabled: boolean;
  script: string;
}

/** A saved / persisted config, or undefined when it does not have the expected shape. */
export function coerceAssertionConfig(value: unknown): MessageAssertionConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { enabled, script } = value as { enabled?: unknown; script?: unknown };
  if (typeof enabled !== 'boolean' || typeof script !== 'string') return undefined;
  return { enabled, script };
}

/**
 * Rehydrate guard: on every connection in `connections`, keep `key` only when
 * it is a well-formed config (mutates in place, as `onRehydrate` allows).
 */
export function sanitizeAssertionConfigs(connections: unknown, key: string): void {
  if (!connections || typeof connections !== 'object') return;
  for (const conn of Object.values(connections as Record<string, unknown>)) {
    if (!conn || typeof conn !== 'object' || !(key in conn)) continue;
    const record = conn as Record<string, unknown>;
    const config = coerceAssertionConfig(record[key]);
    if (config) record[key] = config;
    else delete record[key];
  }
}

/** A log entry that can carry the outcome of its connection's assertion script. */
interface AssertableMessage {
  id: string;
  assertion?: MessageAssertionResult;
}

/**
 * `connections` with `result` written onto message `messageId` of the list at
 * `key` on connection `connectionId`, or null when either is gone (the log was
 * cleared or the entry evicted while the script ran).
 */
export function withMessageAssertion<
  K extends string,
  C extends Record<K, readonly AssertableMessage[]>,
>(
  connections: Record<string, C>,
  connectionId: string,
  key: K,
  messageId: string,
  result: MessageAssertionResult
): Record<string, C> | null {
  const connection = connections[connectionId];
  if (!connection) return null;
  const list: readonly AssertableMessage[] = connection[key];
  const index = list.findIndex((m) => m.id === messageId);
  if (index < 0) return null;
  const next = list.map((m, i) => (i === index ? { ...m, assertion: result } : m));
  return { ...connections, [connectionId]: { ...connection, [key]: next } };
}
