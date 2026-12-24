import type { McpSdkClient } from './mcp-sdk-client';

/** Longest a disconnect waits for the server to answer the session `DELETE`. */
const TERMINATE_TIMEOUT_MS = 2_000;

/** Disconnects under way, so quitting can wait for them. */
const closing = new Set<Promise<void>>();

/**
 * End a session: `DELETE` it so the server can free it, then close. Closing
 * aborts whatever the transport still has on the wire, the `DELETE` included,
 * so it has to wait; without a session (a pending connect) it starts at once.
 * Never rejects.
 */
async function terminateThenClose(client: McpSdkClient): Promise<void> {
  const terminated = client.terminateSession().catch(() => undefined);
  if (client.hasSession()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, TERMINATE_TIMEOUT_MS);
    });
    await Promise.race([terminated, timeout]);
    clearTimeout(timer);
  }
  await client.close().catch(() => undefined);
}

export function disposeMcpSdkClient(client: McpSdkClient): void {
  const closed = terminateThenClose(client).finally(() => closing.delete(closed));
  closing.add(closed);
}

/** Settles once every disconnect under way has finished. */
export async function mcpDisposalsSettled(): Promise<void> {
  await Promise.all(closing);
}
