import { Filter, Plug, Search, Send, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { DesktopOnlyBadge } from '@/components/shared/DesktopOnlyBadge';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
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
import { Input } from '@/components/ui/input';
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
import { WsDisconnectControl } from '@/features/websocket/components/WsDisconnectControl';
import { WsPingControl } from '@/features/websocket/components/WsPingControl';
import { useSelectedFrame } from '@/features/websocket/hooks/useSelectedFrame';
import { startFrameAssertionWatcher } from '@/features/websocket/lib/frameAssertions';
import {
  sendComposedWebSocketMessage,
  sendFormatToTemplateFormat,
  templateFormatToSendFormat,
  type WebSocketSendFormat,
} from '@/features/websocket/lib/sendComposedMessage';
import { websocketManager } from '@/features/websocket/lib/websocketManager';
import type { WsCloseOptions } from '@/features/websocket/lib/wsControlFrames';
import { wsExportName, wsToLogEntries } from '@/features/websocket/lib/wsLogExport';
import type { WebSocketMessageType } from '@/features/websocket/store/useWebSocketStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { resolveWebSocketConnect } from '@/lib/shared/connectSpec';
import { formatBytes, formatClockTime } from '@/lib/shared/console-format';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { filteredEmptyText } from '@/lib/shared/messageLog';
import { modLabel } from '@/lib/shared/shortcuts';
import {
  getWebSocketComposerDraft,
  setWebSocketComposerDraft,
} from '@/lib/shared/streaming/composerDrafts';
import {
  newTemplateId,
  nextTemplateName,
  type WebSocketMessageTemplate,
} from '@/lib/shared/streaming/messageTemplates';
import { useComposerDraftSync } from '@/lib/shared/streaming/useComposerDraftSync';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn, formatUptime } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';
import {
  FrameAssertionBadge,
  FrameAssertionButton,
  FrameAssertionDetails,
} from './FrameAssertionControls';

type SendFormat = WebSocketSendFormat;

const formatSize = (content: string): string => formatBytes(new Blob([content]).size);

const PREVIEW_CHARS = 240;
// Only this much of a payload is scanned for the one-line preview, so a 50 KB
// frame costs the same as a short one.
const PREVIEW_SCAN_CHARS = 4096;

function previewContent(content: string): string {
  const head = content.length > PREVIEW_SCAN_CHARS ? content.slice(0, PREVIEW_SCAN_CHARS) : content;
  const collapsed = head.replace(/\s+/g, ' ').trim();
  return collapsed.length > PREVIEW_CHARS || head.length < content.length
    ? `${collapsed.slice(0, PREVIEW_CHARS)}…`
    : collapsed;
}

// Messages are immutable once logged, so the row's size label and preview are
// computed once per message instead of on every 100 ms flush re-render.
const rowSummaryCache = new WeakMap<object, { size: string; preview: string }>();

function rowSummary(msg: { content: string; dataType?: string }): {
  size: string;
  preview: string;
} {
  let summary = rowSummaryCache.get(msg);
  if (!summary) {
    summary = {
      size: msg.dataType === 'binary' ? 'bin' : formatSize(msg.content),
      preview: previewContent(msg.content),
    };
    rowSummaryCache.set(msg, summary);
  }
  return summary;
}

function DirTag({ type }: { type: WebSocketMessageType }) {
  if (type === 'sent') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-proto-ws)',
          background: 'color-mix(in srgb, var(--color-proto-ws) 16%, transparent)',
        }}
      >
        → tx
      </span>
    );
  }
  if (type === 'received') {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
        style={{
          color: 'var(--color-success)',
          background: 'color-mix(in srgb, var(--color-success) 16%, transparent)',
        }}
      >
        ← rx
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 h-5 font-mono font-bold text-sp-9"
      style={{
        color: 'var(--color-warning)',
        background: 'color-mix(in srgb, var(--color-warning) 16%, transparent)',
      }}
    >
      sys
    </span>
  );
}

function UptimeStat({ connectedAt, isConnected }: { connectedAt?: number; isConnected: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!isConnected) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [isConnected]);
  const duration = isConnected && connectedAt ? now - connectedAt : 0;
  return <Stat label="Uptime" value={duration > 0 ? formatUptime(duration) : '—'} />;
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
    getWebSocketComposerDraft,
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
    setHeaders,
    setProtocols,
    patchControlState,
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
      setHeaders: s.setHeaders,
      setProtocols: s.setProtocols,
      patchControlState: s.patchControlState,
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

  // App-wide and idempotent: per-frame assertion scripts (#931) keep running
  // for background tabs, so the watcher is never torn down on unmount.
  useEffect(() => {
    startFrameAssertionWatcher();
  }, []);

  // Counts (memoised so we don't walk the full message list on every render).
  const counts = useMemo(() => {
    if (!connection) return { sent: 0, received: 0 };
    let sent = 0;
    let received = 0;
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
  const deflateDisabled = connection.perMessageDeflate === false;
  const configCount =
    connection.headers.length + connection.protocols.length + (deflateDisabled ? 1 : 0);
  // What the server accepted on the current connection (#923).
  const negotiated = isConnected ? connection.negotiated : undefined;
  const configOpen = configOpenOverride ?? configCount > 0;

  const handleConnect = async () => {
    const spec = resolveWebSocketConnect(connection);
    if (!spec.ok) {
      addMessage(activeConnectionId, 'system', `Connection refused: ${spec.error}`);
      return;
    }
    const { url, headers } = spec;
    try {
      // ws:// would carry URL / handshake credentials in cleartext (#898).
      if (cleartextGuard.needsConfirm(url, { headers }) && !(await cleartextGuard.confirm())) {
        return;
      }
      websocketManager.connect(
        activeConnectionId,
        url,
        connection.protocols.length > 0 ? connection.protocols : undefined,
        Object.keys(headers).length > 0 ? headers : undefined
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

  const configPanel = (
    <Floater radius="panel" className="flex h-full flex-col gap-3 overflow-auto px-3 py-3">
      <div>
        <label htmlFor="ws-subprotocols" className="text-sp-11 font-medium text-sp-muted">
          Subprotocols
        </label>
        {/* Plain input: subprotocols are sent as typed ({{vars}} are not resolved). */}
        <Input
          id="ws-subprotocols"
          value={connection.protocols.join(', ')}
          onChange={(e) =>
            setProtocols(
              activeConnectionId,
              e.target.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            )
          }
          placeholder="comma-separated, e.g. graphql-transport-ws"
          className="h-7 mt-1 font-mono text-sp-12"
          aria-label="WebSocket subprotocols"
        />
      </div>
      <div>
        <span className="text-sp-11 font-medium text-sp-muted">Handshake headers</span>
        <DesktopOnlyBadge title="The browser WebSocket API cannot send handshake headers — headers set here are only sent by the desktop app." />
        <div className="mt-1">
          <KeyValueTable
            items={connection.headers}
            onChange={(headers) => setHeaders(activeConnectionId, headers)}
            itemLabel="header"
            addLabel="Add header"
            resolvesVariables="request"
            httpHeaders
          />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <ToggleField
          checked={!deflateDisabled}
          onChange={(v) => patchControlState(activeConnectionId, { perMessageDeflate: v })}
          disabled={!hasCapability('websocket.perMessageDeflateToggle')}
          ariaLabel="Offer permessage-deflate compression"
          size="sm"
        />
        <span className="text-sp-11 font-medium text-sp-muted">
          Offer permessage-deflate compression
        </span>
        <DesktopOnlyBadge title="The browser always negotiates compression itself — the permessage-deflate offer can only be turned off in the desktop app." />
      </div>
    </Floater>
  );

  const logPanel = (
    <div className="@container flex min-h-0 flex-1 flex-col gap-2.5 h-full">
      {/* Stats row */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 px-1 shrink-0">
        <UptimeStat connectedAt={connection.lastConnectedAt} isConnected={isConnected} />
        <Stat
          label="↑ Messages"
          value={<span style={{ color: 'var(--color-proto-ws)' }}>{counts.sent}</span>}
        />
        <Stat
          label="↓ Messages"
          value={<span style={{ color: 'var(--color-success)' }}>{counts.received}</span>}
        />
        <Stat
          label="Latency"
          value={connection.lastPingRttMs !== undefined ? `${connection.lastPingRttMs} ms` : '—'}
        />
        <Stat
          label="Protocol"
          value={
            negotiated
              ? negotiated.protocol || 'none'
              : connection.protocols.length > 0
                ? connection.protocols[0]
                : 'default'
          }
        />
        {negotiated?.extensions ? <Stat label="Extensions" value={negotiated.extensions} /> : null}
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
      </div>

      {/* Two columns; below ~1100px of available width (the sidebar takes
          space, so a container query, not the viewport) the log stacks above
          the detail + compose column. */}
      <div className="flex flex-1 min-h-0 flex-col gap-2.5 @min-[1100px]:flex-row">
        {/* Event log (flex: 1.4) */}
        <Floater
          radius="panel"
          className="relative flex flex-col min-h-0 overflow-hidden"
          style={{ flex: 1.4 }}
        >
          {/* Header */}
          <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 min-h-10 border-b border-sp-line shrink-0">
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
            <FrameAssertionButton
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
            className="grid items-center gap-3 px-3 h-7 border-b border-sp-line shrink-0 sp-label"
            style={{ gridTemplateColumns: '52px 88px 64px 1fr' }}
          >
            <span>DIR</span>
            <span>TIME</span>
            <span>SIZE</span>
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
              <div className="py-10 text-center text-sp-dim text-sp-12">
                {connection.messages.length === 0
                  ? 'No messages yet. Connect to start sending and receiving messages.'
                  : filteredEmptyText('message', newCount)}
              </div>
            ) : (
              visibleMessages.map((msg) => {
                const selected = msg.id === selectedMessageId;
                const summary = rowSummary(msg);
                return (
                  <button
                    key={msg.id}
                    type="button"
                    onClick={() => setSelectedMessageId(msg.id)}
                    className={cn(
                      'grid w-full items-center gap-3 px-3 py-1.5 text-left border-l-2 transition-colors sp-stream-row',
                      selected
                        ? 'bg-sp-active border-sp-accent'
                        : 'border-transparent hover:bg-sp-hover'
                    )}
                    style={{ gridTemplateColumns: '52px 88px 64px 1fr' }}
                  >
                    <DirTag type={msg.type} />
                    <span className="text-sp-dim text-sp-11 tabular-nums">
                      {formatClockTime(msg.timestamp)}
                    </span>
                    <span className="text-sp-dim text-sp-11">{summary.size}</span>
                    <span className="flex min-w-0 items-center text-sp-12 text-sp-text">
                      <span className="truncate">{summary.preview}</span>
                      <FrameAssertionBadge result={msg.assertion} />
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
        </Floater>

        {/* Right column */}
        <div className="flex flex-col gap-2.5 min-h-0 @max-[1099px]:flex-row" style={{ flex: 1 }}>
          {/* Selected message */}
          <Floater radius="panel" className="flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="flex items-center gap-2 px-3 h-10 border-b border-sp-line shrink-0">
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
                  <FrameAssertionDetails result={selectedMessage.assertion} />
                  <pre className="whitespace-pre-wrap break-words text-sp-12 text-sp-text">
                    {selectedPretty}
                  </pre>
                </CodeEditorFrame>
              ) : (
                <div className="flex h-full items-center justify-center text-sp-dim text-sp-12">
                  Select a message to inspect it.
                </div>
              )}
            </div>
          </Floater>

          {/* Compose */}
          <Floater radius="panel" className="flex flex-1 flex-col min-h-0 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 min-h-10 border-b border-sp-line shrink-0">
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
              <CodeEditorFrame gutter={false} className="h-full">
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
                  className="block h-full w-full resize-none bg-transparent text-sp-text font-mono text-sp-12 outline-none placeholder:text-sp-dim disabled:opacity-50"
                />
              </CodeEditorFrame>
            </div>
            <div className="flex items-center gap-2 px-3 h-10 border-t border-sp-line shrink-0">
              <Button
                variant="glow"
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
    <div className="flex flex-1 flex-col gap-2.5 bg-transparent p-3 overflow-hidden">
      <cleartextGuard.Dialog />
      {/* Connection bar */}
      <Floater radius="pill" className="flex items-center gap-2 px-3 h-12 shrink-0">
        <ProtoChip protocol="WS" />
        <span className="text-sp-dim font-mono text-sp-13 select-none" aria-hidden="true">
          ›
        </span>
        <div className="flex-1 flex items-center gap-2 min-w-0">
          {isConnected || isConnecting ? (
            <span className="font-mono text-sp-13 text-sp-text truncate">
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
              textClassName="px-1 text-sp-13 placeholder:italic"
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
          config={<div className="h-full pb-2.5">{configPanel}</div>}
          log={<div className="h-full pt-2.5">{logPanel}</div>}
        />
      ) : (
        logPanel
      )}
    </div>
  );
}

export default withErrorBoundary(WebSocketClient);
