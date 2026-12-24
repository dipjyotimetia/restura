import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { Input } from '@/components/ui/input';
import { Floater, ToggleField } from '@/components/ui/spatial';
import { AuthTab } from '@/features/auth/components/AuthTab';
import type { IssuedTokenWriter } from '@/features/auth/components/editors/types';
import { savedItemRequestId } from '@/features/auth/lib/savedItemRequestId';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig } from '@/types';

const NO_AUTH: AuthConfig = { type: 'none' };

/** Count of configured options, for the "Options" toggle badge. */
export function webSocketOptionsCount(connection: {
  headers: unknown[];
  protocols: unknown[];
  perMessageDeflate?: boolean;
  auth?: AuthConfig;
}): number {
  return (
    connection.headers.length +
    connection.protocols.length +
    (connection.perMessageDeflate === false ? 1 : 0) +
    (connection.auth && connection.auth.type !== 'none' ? 1 : 0)
  );
}

/**
 * Pins an OAuth 2.0 token flow to connection `connectionId`: the token merges
 * into that connection's auth when it arrives, not into a request tab that
 * shares the saved item's request id. Dropped when the connection is gone.
 */
export function bindWebSocketTokenTarget(connectionId: string): IssuedTokenWriter {
  return (apply) => {
    const store = useWebSocketStore.getState();
    const conn = store.connections[connectionId];
    if (!conn) return;
    const next = apply(conn.auth ?? NO_AUTH);
    if (next) store.setAuth(connectionId, next);
  };
}

/** Keeps the text as typed: re-joining the parsed list would eat the comma being typed. */
function SubprotocolsInput({
  protocols,
  onChange,
}: {
  protocols: string[];
  onChange: (protocols: string[]) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      id="ws-subprotocols"
      value={draft ?? protocols.join(', ')}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(
          e.target.value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        );
      }}
      onBlur={() => setDraft(null)}
      placeholder="comma-separated, e.g. graphql-transport-ws"
      className="h-7 mt-1 font-mono text-sp-12"
      aria-label="WebSocket subprotocols"
    />
  );
}

interface WebSocketConnectionOptionsProps {
  connectionId: string;
  /** Collection item the tab was opened from: folder / collection auth is inherited from it. */
  savedRequestId?: string | undefined;
}

/**
 * Handshake options of a WebSocket connection: subprotocols, headers, auth
 * (#894) and the permessage-deflate offer.
 */
export function WebSocketConnectionOptions({
  connectionId,
  savedRequestId,
}: WebSocketConnectionOptionsProps) {
  const connection = useWebSocketStore((s) => s.connections[connectionId]);
  const requestId = useCollectionStore((s) => savedItemRequestId(savedRequestId, s.collections));
  const { setHeaders, setProtocols, setAuth, patchControlState } = useWebSocketStore(
    useShallow((s) => ({
      setHeaders: s.setHeaders,
      setProtocols: s.setProtocols,
      setAuth: s.setAuth,
      patchControlState: s.patchControlState,
    }))
  );
  if (!connection) return null;
  const deflateDisabled = connection.perMessageDeflate === false;

  return (
    <Floater radius="panel" className="flex h-full flex-col gap-3 overflow-auto px-3 py-3">
      <div>
        <label htmlFor="ws-subprotocols" className="sp-label">
          Subprotocols
        </label>
        {/* {{vars}} resolve at connect time, like the URL and headers (#890). */}
        <SubprotocolsInput
          protocols={connection.protocols}
          onChange={(protocols) => setProtocols(connectionId, protocols)}
        />
      </div>
      <div>
        <span className="sp-label">Handshake headers</span>
        <DesktopOnlyBadge title="The browser WebSocket API cannot send handshake headers — headers set here are only sent by the desktop app." />
        <div className="mt-1">
          <KeyValueTable
            items={connection.headers}
            onChange={(headers) => setHeaders(connectionId, headers)}
            itemLabel="header"
            addLabel="Add header"
            resolvesVariables="request"
            httpHeaders
          />
        </div>
      </div>
      <div>
        <span className="sp-label">Auth</span>
        <DesktopOnlyBadge title="Auth is sent as handshake headers, which only the desktop app can send. In the browser, only an API key sent as a query parameter reaches the server." />
        <div className="mt-1">
          <AuthTab
            request={{ id: requestId ?? connectionId, auth: connection.auth ?? NO_AUTH }}
            onChange={(auth) => setAuth(connectionId, auth)}
            bindTokenTarget={() => bindWebSocketTokenTarget(connectionId)}
            protocol="websocket"
            ariaLabel="WebSocket authentication type"
            className="rounded-sp-card border border-sp-line"
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <ToggleField
          checked={!deflateDisabled}
          onChange={(v) => patchControlState(connectionId, { perMessageDeflate: v })}
          disabled={!hasCapability('websocket.perMessageDeflateToggle')}
          ariaLabel="Offer permessage-deflate compression"
          size="sm"
        />
        <span className="sp-label">Offer permessage-deflate compression</span>
        <DesktopOnlyBadge title="The browser always negotiates compression itself — the permessage-deflate offer can only be turned off in the desktop app." />
      </div>
    </Floater>
  );
}
