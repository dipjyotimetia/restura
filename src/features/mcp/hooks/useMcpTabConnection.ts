import { useEffect } from 'react';
import { type McpConnection, useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useActiveRequest, useActiveTabId } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import type { McpRequest } from '@/types';

interface McpTabConnection {
  activeTabId: string | null;
  request: McpRequest | null;
  /** The tab's own connection record; null for one render on a new tab. */
  active: McpConnection | null;
}

/** The connection record the given tab owns, or null before its first view. */
export function useMcpConnectionForTab(tabId: string | null): McpConnection | null {
  return useMcpStore((state) => {
    const id = tabId ? state.connectionByTabId[tabId] : undefined;
    return id ? (state.connections[id] ?? null) : null;
  });
}

/**
 * The active MCP tab's request and connection record. Each tab owns one record
 * (created on first view, dropped when the tab closes), so results, log, events
 * and roots never show in another tab. The endpoint is mirrored one way, from
 * the request onto the record, which AI Lab uses as an MCP profile.
 */
export function useMcpTabConnection(): McpTabConnection {
  const activeTabId = useActiveTabId();
  const request = useActiveRequest('mcp');
  const active = useMcpConnectionForTab(activeTabId);
  const { ensureConnectionForTab, takeLegacyRoots, setUrl, setTransport, setHeaders } =
    useMcpStore.getState();

  const isMcpTab = request !== null;
  useEffect(() => {
    if (activeTabId && isMcpTab) ensureConnectionForTab(activeTabId);
  }, [activeTabId, isMcpTab, ensureConnectionForTab]);

  const connectionId = active?.id;
  const { url, transport, headers } = request ?? {};
  useEffect(() => {
    const connection = connectionId && useMcpStore.getState().connections[connectionId];
    if (!connection || !activeTabId || url === undefined) return;
    // Roots an older version kept on the shared record move to the request, but
    // only to the server they were set for: they name local folders.
    const legacyRoots = takeLegacyRoots(connectionId);
    const { updateRequestForTab } = useRequestStore.getState();
    if (legacyRoots?.length && connection.url === url) {
      // A tab without edits is reloaded from its saved request at the next launch,
      // which does not hold these folders: there they are an unsaved change.
      const tab = useRequestStore.getState().tabs.find(({ id }) => id === activeTabId);
      const keepClean = tab?.savedRequestId === undefined;
      updateRequestForTab(activeTabId, { roots: legacyRoots }, { keepClean });
    }
    if (connection.url !== url) setUrl(connectionId, url);
    if (transport !== undefined && connection.transport !== transport) {
      setTransport(connectionId, transport);
    }
    if (headers !== undefined && connection.headers !== headers) setHeaders(connectionId, headers);
  }, [
    activeTabId,
    connectionId,
    url,
    transport,
    headers,
    takeLegacyRoots,
    setUrl,
    setTransport,
    setHeaders,
  ]);

  return { activeTabId, request, active };
}
