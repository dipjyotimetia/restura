import { Filter, Plug, Search, Send, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import { LOG_CHUNK_INSET, LogEmpty, StreamStats } from '@/components/shared/messageLog/LogParts';
import { LogRows } from '@/components/shared/messageLog/LogRows';
import {
  MessageAssertionButton,
  MessageAssertionDetails,
} from '@/components/shared/messageLog/MessageAssertionControls';
import {
  DroppedNotice,
  FreezeToggle,
  JumpToLatestPill,
  LogExportMenu,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { MessageTemplateList } from '@/components/shared/messageTemplates/MessageTemplateList';
import { StreamSplit } from '@/components/shared/StreamSplit';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  CodeEditorFrame,
  ConnectionStatusBadge,
  CountToggle,
  Floater,
  Kbd,
  PrimaryAction,
  ProtoChip,
  Segmented,
  Stat,
  TextField,
  ToggleField,
  VariableText,
} from '@/components/ui/spatial';
import { WebSocketCodeButton } from '@/features/websocket/components/WebSocketCodeDialog';
import {
  WebSocketConnectionOptions,
  webSocketOptionsCount,
} from '@/features/websocket/components/WebSocketConnectionOptions';
import {
  MESSAGE_GRID,
  previewContent,
  WebSocketMessageRow,
} from '@/features/websocket/components/WebSocketMessageRow';
import { WsDisconnectControl } from '@/features/websocket/components/WsDisconnectControl';
import { WsPingControl } from '@/features/websocket/components/WsPingControl';
import { useSelectedFrame } from '@/features/websocket/hooks/useSelectedFrame';
import { startFrameAssertionWatcher } from '@/features/websocket/lib/frameAssertions';
import { webSocketLogin } from '@/features/websocket/lib/loginConnect';
import {
  sendComposedWebSocketMessage,
  sendFormatToTemplateFormat,
  templateFormatToSendFormat,
  type WebSocketSendFormat,
} from '@/features/websocket/lib/sendComposedMessage';
import { websocketManager } from '@/features/websocket/lib/websocketManager';
import { webSocketDraftOf } from '@/features/websocket/lib/websocketPreset';
import type { WsCloseOptions } from '@/features/websocket/lib/wsControlFrames';
import { wsExportName, wsToLogEntries } from '@/features/websocket/lib/wsLogExport';
import type { WebSocketMessageType } from '@/features/websocket/store/useWebSocketStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { formatClockTime } from '@/lib/shared/console-format';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { filteredEmptyText } from '@/lib/shared/messageLog';
import { modLabel } from '@/lib/shared/shortcuts';
import { setWebSocketComposerDraft } from '@/lib/shared/streaming/composerDrafts';
import {
  newTemplateId,
  nextTemplateName,
  type WebSocketMessageTemplate,
} from '@/lib/shared/streaming/messageTemplates';
import { useComposerDraftSync } from '@/lib/shared/streaming/useComposerDraftSync';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn, formatUptime } from '@/lib/shared/utils';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useActiveTabField, useActiveTabId } from '@/store/selectors';

type SendFormat = WebSocketSendFormat;

function UptimeStat({ connectedAt, isConnected }: { connectedAt?: number; isConnected: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!isConnected) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [isConnected]);
  const duration = isConnected && connectedAt ? now - connectedAt : 0;
  return <Stat inline label="Uptime" value={duration > 0 ? formatUptime(duration) : '—'} />;
}

function WebSocketClient() {
  const [message, setMessage] = useState('');
  const [sendFormat, setSendFormat] = useState<SendFormat>('json');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  // null = auto (open only when something is configured); boolean = user override.
  const [configOpenOverride, setConfigOpenOverride] = useState<boolean | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const cleartextGuard = useCleartextCredentialsGuard();

  const activeTabId = useActiveTabId();
  const savedRequestId = useActiveTabField(tabScopeItemId);

  const connectionByTabId = useWebSocketStore((s) => s.connectionByTabId);
  const messageFilter = useWebSocketStore((s) => s.messageFilter);
  const searchQuery = useWebSocketStore((s) => s.searchQuery);
  const activeConnectionId = activeTabId ? (connectionByTabId[activeTabId] ?? null) : null;
  const connection = useWebSocketStore((s) =>
    activeConnectionId ? (s.connections[activeConnectionId] ?? null) : null
  );
  // Composer ⇄ draft map: an opened collection item seeds it; Save to
  // Collection reads it (#1209).
  useComposerDraftSync(
    activeConnectionId,
    { body: message, format: sendFormatToTemplateFormat(sendFormat) },
    webSocketDraftOf,
    setWebSocketComposerDraft,
    (draft) => {
      setMessage(draft.body);
      setSendFormat(templateFormatToSendFormat(draft.format));
    },
    { body: '', format: 'json' }
  );
  const {
    ensureConnectionForTab,
    updateConnectionUrl,
    setAutoReconnect,
    clearMessages,
    setMessageFilter,
    setSearchQuery,
    getFilteredMessages,
    setTemplates,
    setFrameAssertion,
    addMessage,
  } = useWebSocketStore(
    useShallow((s) => ({
      ensureConnectionForTab: s.ensureConnectionForTab,
      updateConnectionUrl: s.updateConnectionUrl,
      setAutoReconnect: s.setAutoReconnect,
      clearMessages: s.clearMessages,
      setMessageFilter: s.setMessageFilter,
      setSearchQuery: s.setSearchQuery,
      getFilteredMessages: s.getFilteredMessages,
      setTemplates: s.setTemplates,
      setFrameAssertion: s.setFrameAssertion,
      addMessage: s.addMessage,
    }))
  );

  useEffect(() => {
    if (activeTabId) ensureConnectionForTab(activeTabId);
  }, [activeTabId, ensureConnectionForTab]);

  // Selection, freeze and the (store-level) filter/search belong to one
  // connection: never carry tab A's view state onto tab B's log.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeConnectionId is the reset trigger
  useEffect(() => {
    setSelectedMessageId(null);
    setFrozen(false);
    setMessageFilter('all');
    setSearchQuery('');
  }, [activeConnectionId, setMessageFilter, setSearchQuery]);

  // App-wide, idempotent, never torn down: frame assertions run in background tabs.
  useEffect(() => {
    startFrameAssertionWatcher();
  }, []);

  // Counts (memoised so we don't walk the full message list on every render).
  const counts = useMemo(() => {
    if (!connection) return { sent: 0, received: 0 };
    let { sent, received } = connection.evicted ?? { sent: 0, received: 0 };
    for (const m of connection.messages) {
      if (m.type === 'sent') sent++;
      else if (m.type === 'received') received++;
    }
    return { sent, received };
  }, [connection]);

  // Suppresses per-row entry animation while messages arrive faster than ~10/s.
  // Must sit above the early return below (rules of hooks).
  const rapidStream = useRapidAppendFlag(connection?.messages.length ?? 0);
  // Memoised like MQTT/SSE/Kafka/Socket.IO: a fresh array each render defeats
  // useFrozenView's memo and re-filtered the log on every composer keystroke.
  const connectionMessages = connection?.messages;
  // biome-ignore lint/correctness/useExhaustiveDependencies: getFilteredMessages reads messages/filter/search via get(); they are the recompute triggers
  const filteredMessages = useMemo(
    () => (activeConnectionId ? getFilteredMessages(activeConnectionId) : []),
    [activeConnectionId, connectionMessages, getFilteredMessages, messageFilter, searchQuery]
  );
  const { visible: visibleMessages, newCount } = useFrozenView(filteredMessages, frozen);
  const {
    message: selectedMessage,
    pretty: selectedPretty,
    size: selectedSize,
  } = useSelectedFrame(connectionMessages, selectedMessageId);
  const byteCount = useMemo(() => new Blob([message]).size, [message]);
  const stick = useStickToBottom<HTMLDivElement>(
    appendedVersion(visibleMessages.length, connection?.droppedCount)
  );
  useConnectionStatusAnnouncements('WebSocket', connection?.status);

  if (!connection || !activeConnectionId) {
    return (
      <div className="flex-1 flex items-center justify-center bg-transparent">
        <p className="text-sp-12 text-sp-dim font-mono">Preparing WebSocket connection…</p>
      </div>
    );
  }

  const isConnected = connection.status === 'connected';
  const isConnecting = connection.status === 'connecting' || connection.status === 'reconnecting';
  const configCount = webSocketOptionsCount(connection);
  // What the server accepted on the current connection (#923).
  const negotiated = isConnected ? connection.negotiated : undefined;
  const configOpen = configOpenOverride ?? configCount > 0;

  const handleConnect = async () => {
    const login = webSocketLogin({ ...connection, savedRequestId });
    const refused = login.refresh && (await login.refresh());
    const target = refused ?? login.resolve();
    if (!target.ok) {
      addMessage(activeConnectionId, 'system', `Connection refused: ${target.error}`);
      return;
    }
    const { args, spec } = target;
    try {
      // ws:// carries credentials in cleartext (#898); configured auth always confirms.
      if (
        cleartextGuard.needsConfirm(spec.url, {
          headers: spec.headers,
          force: spec.credentialed,
        }) &&
        !(await cleartextGuard.confirm())
      ) {
        return;
      }
      websocketManager.connect(
        activeConnectionId,
        args.url,
        args.protocols,
        args.headers,
        args.auth,
        args.secretVariables,
        args.displayUrl,
        args.renew
      );
    } catch (error) {
      console.error('Failed to connect:', error);
    }
  };

  const handleDisconnect = (close?: WsCloseOptions) => {
    websocketManager.disconnect(activeConnectionId, true, close);
  };

  // {{var}} resolution, unresolved warnings and secret masking live in the
  // helper (#927); the composer keeps the unresolved text.
  const handleSendMessage = () => {
    if (sendComposedWebSocketMessage(activeConnectionId, message, sendFormat)) setMessage('');
  };
  const templates = connection.templates ?? [];
  const createTemplate = (): WebSocketMessageTemplate | null =>
    message.trim()
      ? {
          id: newTemplateId(),
          name: nextTemplateName(templates, 'Message'),
          body: message,
          format: sendFormatToTemplateFormat(sendFormat),
        }
      : null;

  const handleClearMessages = () => {
    clearMessages(activeConnectionId);
    setSelectedMessageId(null);
  };

  const sendDisabled = !isConnected || !message.trim();

  const logPanel = (
    <div className="@container flex min-h-0 flex-1 flex-col gap-pane h-full">
      {/* Stats row */}
      <StreamStats>
        <UptimeStat connectedAt={connection.lastConnectedAt} isConnected={isConnected} />
        <Stat
          inline
          label="↑ Messages"
          value={<span style={{ color: 'var(--color-proto-ws)' }}>{counts.sent}</span>}
        />
        <Stat
          inline
          label="↓ Messages"
          value={<span style={{ color: 'var(--color-success)' }}>{counts.received}</span>}
        />
        <Stat
          inline
          label="Latency"
          value={connection.lastPingRttMs !== undefined ? `${connection.lastPingRttMs} ms` : '—'}
        />
        <Stat
          inline
          label="Protocol"
          value={
            negotiated
              ? negotiated.protocol || 'none'
              : connection.protocols.length > 0
                ? connection.protocols[0]
                : 'default'
          }
        />
        {negotiated?.extensions ? (
          <Stat inline label="Extensions" value={negotiated.extensions} />
        ) : null}
        <div className="flex-1" />
        <div className="flex items-center gap-2">
          <span className="sp-label">Auto-reconnect</span>
          <ToggleField
            checked={connection.autoReconnect}
            onChange={(v) => setAutoReconnect(activeConnectionId, v)}
            disabled={isConnected}
            ariaLabel="Auto-reconnect"
            size="sm"
          />
        </div>
      </StreamStats>

      {/* Two columns; below ~1100px of available width (the sidebar takes
          space, so a container query, not the viewport) the log stacks above
          the detail + compose column. */}
      <div className="flex flex-1 min-h-0 flex-col gap-pane short:min-h-[420px] short:shrink-0 @min-[1100px]:flex-row">
        {/* Event log (flex: 1.4) */}
        <Floater
          radius="panel"
          className="relative flex flex-col min-h-0 overflow-hidden"
          style={{ flex: 1.4 }}
        >
          {/* Header */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-1 min-h-9 border-b border-sp-line shrink-0">
            <span className="text-sp-13 font-medium text-sp-text">Messages</span>
            <span className="text-sp-11 text-sp-dim font-mono">({connection.messages.length})</span>
            <div className="flex-1" />
            <TextField
              size="sm"
              mono
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search…"
              leadingIcon={<Search className="h-3.5 w-3.5" />}
              className="w-44 min-w-28 shrink"
              aria-label="Search messages"
            />
            <Select
              value={messageFilter}
              onValueChange={(value) => setMessageFilter(value as WebSocketMessageType | 'all')}
            >
              <SelectTrigger
                aria-label="Filter messages"
                className="h-7 w-28 bg-sp-surface-lo border-sp-line text-sp-12 font-mono"
              >
                <Filter className="h-3 w-3 mr-1 text-sp-dim" />
                <SelectValue placeholder="Filter" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="sent">Sent</SelectItem>
                <SelectItem value="received">Received</SelectItem>
                <SelectItem value="system">System</SelectItem>
              </SelectContent>
            </Select>
            <FreezeToggle frozen={frozen} newCount={newCount} onChange={setFrozen} />
            <MessageAssertionButton
              noun="frame"
              config={connection.frameAssertion}
              onChange={(config) => setFrameAssertion(activeConnectionId, config)}
            />
            <LogExportMenu
              entries={() => wsToLogEntries(filteredMessages)}
              name={wsExportName(connection.url)}
              meta={{ protocol: 'websocket', url: connection.url, protocols: connection.protocols }}
              disabled={connection.messages.length === 0}
            />
            <button
              type="button"
              onClick={handleClearMessages}
              disabled={connection.messages.length === 0}
              aria-label="Clear messages"
              title="Clear messages"
              className="inline-flex h-7 w-7 items-center justify-center rounded-sp-btn text-sp-muted hover:bg-sp-hover hover:text-sp-text disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Column header strip */}
          <div
            className={cn(
              'grid items-center gap-3 px-3 h-7 border-b border-sp-line shrink-0 sp-label',
              MESSAGE_GRID
            )}
          >
            <span>DIR</span>
            <span className="max-sm:hidden">TIME</span>
            <span className="max-sm:hidden">SIZE</span>
            <span>PREVIEW</span>
          </div>

          <DroppedNotice dropped={connection.droppedCount} />
          <LogLiveSummary
            count={appendedVersion(connection.messages.length, connection.droppedCount)}
            noun="message"
          />
          {/* Rows */}
          <div
            ref={stick.ref}
            onScroll={stick.onScroll}
            role="log"
            // Fast streams would flood screen readers; status changes are
            // announced once by useConnectionStatusAnnouncements instead.
            aria-live="off"
            aria-label="WebSocket messages"
            className="flex-1 min-h-0 overflow-auto font-mono"
            data-stream-rapid={rapidStream || undefined}
          >
            {visibleMessages.length === 0 ? (
              <LogEmpty>
                {connection.messages.length === 0
                  ? 'No messages yet. Connect to start sending and receiving messages.'
                  : filteredEmptyText('message', newCount)}
              </LogEmpty>
            ) : (
              <LogRows
                items={visibleMessages}
                Row={WebSocketMessageRow}
                rowHeight={32}
                className={LOG_CHUNK_INSET}
                selectedId={selectedMessageId}
                onSelect={setSelectedMessageId}
              />
            )}
          </div>
          <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
        </Floater>

        {/* Right column */}
        <div className="flex flex-col gap-pane min-h-0 @max-[1099px]:flex-row" style={{ flex: 1 }}>
          {/* Selected message */}
          <Floater
            radius="panel"
            className={cn(
              'flex flex-1 flex-col min-h-0 overflow-hidden',
              // Beside compose it takes no room until something is selected. A phone has
              // room for one card: details replace compose until closed.
              !selectedMessage && '@max-[1099px]:hidden'
            )}
          >
            <div className="flex items-center gap-2 px-3 h-9 border-b border-sp-line shrink-0">
              <span className="text-sp-13 font-medium text-sp-text">Selected message</span>
              {selectedMessage && (
                <span className="text-sp-11 text-sp-dim font-mono">
                  {formatClockTime(selectedMessage.timestamp)} · {selectedSize}
                </span>
              )}
              <div className="flex-1" />
              {selectedMessage && (
                <button
                  type="button"
                  onClick={() => setSelectedMessageId(null)}
                  aria-label="Close selected message"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-sp-chip text-sp-muted hover:bg-sp-hover hover:text-sp-text"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex-1 min-h-0 overflow-hidden p-2">
              {selectedMessage ? (
                <CodeEditorFrame gutter={false} className="h-full">
                  <MessageAssertionDetails result={selectedMessage.assertion} />
                  <pre className="whitespace-pre-wrap break-words text-sp-12 text-sp-text">
                    {selectedPretty}
                  </pre>
                </CodeEditorFrame>
              ) : (
                <LogEmpty>Select a message to inspect it.</LogEmpty>
              )}
            </div>
          </Floater>

          {/* Compose */}
          <Floater
            radius="panel"
            className={cn(
              'flex flex-1 flex-col min-h-0 overflow-hidden',
              selectedMessage && 'max-sm:hidden'
            )}
          >
            <div className="flex flex-wrap items-center gap-2 px-3 py-1 min-h-9 border-b border-sp-line shrink-0">
              <span className="text-sp-13 font-medium text-sp-text">Compose</span>
              <CountToggle
                label="Saved"
                count={templates.length}
                expanded={templatesOpen}
                onToggle={() => setTemplatesOpen(!templatesOpen)}
              />
              <div className="flex-1" />
              <Segmented<SendFormat>
                size="sm"
                value={sendFormat}
                onChange={setSendFormat}
                ariaLabel="Send format"
                options={[
                  { value: 'json', label: 'json' },
                  { value: 'text', label: 'text' },
                  { value: 'binary', label: 'binary' },
                ]}
              />
            </div>
            {templatesOpen && (
              <div className="shrink-0 border-b border-sp-line px-2 py-1.5">
                <MessageTemplateList<WebSocketMessageTemplate>
                  templates={templates}
                  onChange={(next) => setTemplates(activeConnectionId, next)}
                  onLoad={(t) => {
                    setMessage(t.body);
                    setSendFormat(templateFormatToSendFormat(t.format));
                  }}
                  onSend={(t) =>
                    sendComposedWebSocketMessage(
                      activeConnectionId,
                      t.body,
                      templateFormatToSendFormat(t.format)
                    )
                  }
                  createFromComposer={createTemplate}
                  canSend={isConnected}
                  describe={(t) => `${t.format} · ${previewContent(t.body)}`}
                  noun="message"
                />
              </div>
            )}
            <div className="flex-1 min-h-0 overflow-hidden p-2">
              <CodeEditorFrame
                gutter={false}
                className="h-full has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-sp-accent"
              >
                <textarea
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  aria-label="Message to send"
                  placeholder={
                    sendFormat === 'binary'
                      ? 'Enter hex bytes (e.g., 48 65 6c 6c 6f)…'
                      : sendFormat === 'json'
                        ? '{ "type": "ping" }'
                        : 'Enter message to send…'
                  }
                  disabled={!isConnected}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      handleSendMessage();
                    }
                  }}
                  className="block h-full w-full resize-none bg-transparent text-sp-text font-mono text-sp-12 focus-visible:outline-none! placeholder:text-sp-dim disabled:opacity-50"
                />
              </CodeEditorFrame>
            </div>
            <div className="flex items-center gap-2 px-3 h-9 border-t border-sp-line shrink-0">
              <Button
                variant="outline"
                size="sm"
                onClick={handleSendMessage}
                disabled={sendDisabled}
                className="h-7"
              >
                <Send className="h-3.5 w-3.5 mr-1" /> Send
              </Button>
              <Kbd size="xs">{modLabel('↵')}</Kbd>
              <div className="flex-1" />
              <span className="text-sp-11 text-sp-dim font-mono tabular-nums">{byteCount} B</span>
            </div>
          </Floater>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex flex-1 flex-col gap-pane bg-transparent px-pane pb-pane pt-1 overflow-hidden short:overflow-y-auto">
      <cleartextGuard.Dialog />
      {/* Connection bar */}
      <Floater radius="pill" className="sp-target-bar flex items-center gap-2 px-2 h-11 shrink-0">
        <ProtoChip protocol="WS" className="max-sm:hidden" />
        <span className="text-sp-dim font-mono text-sp-13 select-none" aria-hidden="true">
          ›
        </span>
        <div className="sp-target-url flex-1 flex items-center gap-2 min-w-0">
          {isConnected || isConnecting ? (
            <span className="font-mono text-sp-13 text-sp-text truncate max-sm:px-1.5">
              <VariableText text={connection.url} />
            </span>
          ) : (
            <VariableUrlInput
              value={connection.url}
              onValueChange={(url) => updateConnectionUrl(activeConnectionId, url)}
              variableScope="request"
              placeholder={ECHO_URLS.websocket}
              aria-label="WebSocket URL"
              className="h-7 flex-1"
              textClassName="px-1.5 text-sp-13 placeholder:italic"
            />
          )}
        </div>
        {!isConnected && !isConnecting && (
          <CountToggle
            label="Options"
            count={configCount}
            expanded={configOpen}
            onToggle={() => setConfigOpenOverride(!configOpen)}
          />
        )}
        <WebSocketCodeButton
          url={connection.url}
          protocols={connection.protocols}
          headers={connection.headers}
          sampleMessage={message}
        />
        <ConnectionStatusBadge
          status={connection.status}
          attempt={connection.reconnectAttempts}
          maxAttempts={connection.maxReconnectAttempts}
          data-testid="websocket-status"
        />
        {isConnected ? (
          <>
            <WsPingControl
              disabled={false}
              onPing={(payload) => websocketManager.ping(activeConnectionId, payload)}
            />
            <WsDisconnectControl onDisconnect={handleDisconnect} />
          </>
        ) : (
          <PrimaryAction
            state={isConnecting ? 'busy' : 'idle'}
            label="Connect"
            icon={<Plug aria-hidden="true" />}
            onAction={() => void handleConnect()}
            onCancel={() => handleDisconnect()}
            busyLabel="Connecting…"
            disabled={!connection.url}
          />
        )}
      </Floater>

      {/* Connection config (handshake headers + subprotocols) — only while
          disconnected, collapsed behind the Options toggle when empty so the
          message console stays above the fold. Open, it gets a resizable pane
          above the log. */}
      {configOpen && !isConnected && !isConnecting ? (
        <StreamSplit
          config={
            <div className="h-full pb-1">
              <WebSocketConnectionOptions
                key={activeConnectionId}
                connectionId={activeConnectionId}
                savedRequestId={savedRequestId}
              />
            </div>
          }
          log={<div className="h-full pt-1">{logPanel}</div>}
        />
      ) : (
        logPanel
      )}
    </div>
  );
}

export default withErrorBoundary(WebSocketClient);
