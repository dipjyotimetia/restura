import { useMemo } from 'react';
import { tryPrettyJson } from '@/features/websocket/lib/prettyJson';
import type { WebSocketMessage } from '@/features/websocket/store/useWebSocketStore';
import { formatBytes } from '@/lib/shared/console-format';

/**
 * The inspector's selected frame, its pretty-printed text and its size.
 * Memoised: re-formatting a large frame on every render (each inbound frame,
 * each composer keystroke) is wasted work. Binary frames report the real
 * payload size, not the size of their hex display text.
 */
export function useSelectedFrame(
  messages: readonly WebSocketMessage[] | undefined,
  selectedId: string | null
) {
  const message = useMemo(
    () => (selectedId && messages?.find((m) => m.id === selectedId)) || null,
    [selectedId, messages]
  );
  const pretty = useMemo(() => (message ? tryPrettyJson(message.content) : ''), [message]);
  const size = useMemo(() => {
    if (!message) return '';
    return formatBytes(message.binaryData?.byteLength ?? new Blob([message.content]).size);
  }, [message]);
  return { message, pretty, size };
}
