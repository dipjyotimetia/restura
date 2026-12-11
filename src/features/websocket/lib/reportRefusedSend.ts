import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';

/**
 * Main answers ws:send asynchronously; the frame is logged as sent when handed
 * over (keeping transcript order), so a refusal — not connected, a payload the
 * IPC schema rejects, a socket write error — is reported right after it.
 */
export function reportRefusedSend(
  connectionId: string,
  result: Promise<{ success: boolean; error?: string }>
): void {
  const report = (reason: string) =>
    useWebSocketStore
      .getState()
      .addMessage(connectionId, 'system', `Send failed: ${reason} — the frame above was not sent`);
  Promise.resolve(result).then(
    (res) => {
      if (!res?.success) report(res?.error ?? 'refused by the desktop app');
    },
    (err: unknown) => report(err instanceof Error ? err.message : String(err))
  );
}
