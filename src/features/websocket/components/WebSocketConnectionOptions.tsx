import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { OptionSection, OptionsPane, OptionToggle } from '@/components/shared/StreamSplit';
import { Input } from '@/components/ui/input';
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
  autoReconnect: boolean;
  auth?: AuthConfig;
}): number {
  return (
    connection.headers.length +
    connection.protocols.length +
    (connection.perMessageDeflate === false ? 1 : 0) +
    (connection.autoReconnect ? 0 : 1) +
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
      placeholder="graphql-transport-ws, chat"
      className="h-7 font-mono text-sp-12"
      aria-label="WebSocket subprotocols"
    />
  );
}

interface WebSocketConnectionOptionsProps {
  connectionId: string;
  /** Collection item the tab was opened from: folder / collection auth is inherited from it. */
  savedRequestId?: string | undefined;
  /** Connecting or connected: the options are what the handshake used, so they are locked. */
  live?: boolean;
}

/**
 * Options of a WebSocket connection: subprotocols, headers, auth (#894),
 * compression and reconnecting, plus what the server accepted (#923).
 */
export function WebSocketConnectionOptions({
  connectionId,
  savedRequestId,
  live = false,
}: WebSocketConnectionOptionsProps) {
  const connection = useWebSocketStore((s) => s.connections[connectionId]);
  const requestId = useCollectionStore((s) => savedItemRequestId(savedRequestId, s.collections));
  const { setHeaders, setProtocols, setAuth, setAutoReconnect, patchControlState } =
    useWebSocketStore(
      useShallow((s) => ({
        setHeaders: s.setHeaders,
        setProtocols: s.setProtocols,
        setAuth: s.setAuth,
        setAutoReconnect: s.setAutoReconnect,
        patchControlState: s.patchControlState,
      }))
    );
  if (!connection) return null;
  const accepted = connection.status === 'connected' ? connection.negotiated : undefined;

  return (
    <OptionsPane>
      {live && <p className="text-sp-12 text-sp-muted">Disconnect to change these options.</p>}
      {(accepted?.protocol || accepted?.extensions) && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sp-12">
          {accepted.protocol && (
            <>
              <dt className="text-sp-muted">Subprotocol in use</dt>
              <dd className="font-mono text-sp-text">{accepted.protocol}</dd>
            </>
          )}
          {accepted.extensions && (
            <>
              <dt className="text-sp-muted">Extensions in use</dt>
              <dd className="font-mono text-sp-text">{accepted.extensions}</dd>
            </>
          )}
        </dl>
      )}
      <fieldset disabled={live} className="contents">
        <div className="space-y-2">
          <label htmlFor="ws-subprotocols" className="sp-label">
            Subprotocols
          </label>
          {/* {{vars}} resolve at connect time, like the URL and headers (#890). */}
          <SubprotocolsInput
            protocols={connection.protocols}
            onChange={(protocols) => setProtocols(connectionId, protocols)}
          />
        </div>
        <OptionSection
          title="Headers"
          aside={
            <DesktopOnlyBadge title="Browsers cannot send WebSocket handshake headers. Only the desktop app sends the headers set here." />
          }
        >
          <KeyValueTable
            items={connection.headers}
            onChange={(headers) => setHeaders(connectionId, headers)}
            itemLabel="header"
            addLabel="Add header"
            resolvesVariables="request"
            httpHeaders
          />
        </OptionSection>
        <OptionSection
          title="Auth"
          aside={
            <DesktopOnlyBadge title="Auth is sent as handshake headers, which only the desktop app can send. In the browser, only an API key sent as a query parameter reaches the server." />
          }
        >
          <AuthTab
            request={{ id: requestId ?? connectionId, auth: connection.auth ?? NO_AUTH }}
            onChange={(auth) => setAuth(connectionId, auth)}
            bindTokenTarget={() => bindWebSocketTokenTarget(connectionId)}
            protocol="websocket"
            ariaLabel="WebSocket authentication type"
          />
        </OptionSection>
        <div>
          <OptionToggle
            label="Auto-reconnect"
            checked={connection.autoReconnect}
            onChange={(on) => setAutoReconnect(connectionId, on)}
            disabled={live}
          />
          <OptionToggle
            label="Offer permessage-deflate compression"
            checked={connection.perMessageDeflate !== false}
            onChange={(on) => patchControlState(connectionId, { perMessageDeflate: on })}
            disabled={live || !hasCapability('websocket.perMessageDeflateToggle')}
          >
            <DesktopOnlyBadge title="Browsers always offer compression. Only the desktop app can turn the offer off." />
          </OptionToggle>
        </div>
      </fieldset>
    </OptionsPane>
  );
}
