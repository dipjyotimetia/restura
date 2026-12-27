import { Plug } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { ComposeBox, ComposeTextarea } from '@/components/shared/messageLog/ComposeBox';
import { LogDetail, LogPayload, PHONE_ONLY } from '@/components/shared/messageLog/LogParts';
import {
  MessageAssertionButton,
  MessageAssertionDetails,
} from '@/components/shared/messageLog/MessageAssertionControls';
import { LogToolbar, useFrozenView } from '@/components/shared/messageLog/MessageLogControls';
import { StreamLog } from '@/components/shared/messageLog/StreamLog';
import { MessageTemplateList } from '@/components/shared/messageTemplates/MessageTemplateList';
import { StreamPanes, StreamSplit } from '@/components/shared/StreamSplit';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import {
  ConnectionStatusBadge,
  CountToggle,
  Floater,
  PrimaryAction,
  Segmented,
  VariableText,
} from '@/components/ui/spatial';
import { WebSocketCodeButton } from '@/features/websocket/components/WebSocketCodeDialog';
import {
  WebSocketConnectionOptions,
  webSocketOptionsCount,
} from '@/features/websocket/components/WebSocketConnectionOptions';
import {
  MESSAGE_COLUMNS,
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
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { formatClockTime } from '@/lib/shared/console-format';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { modLabel } from '@/lib/shared/shortcuts';
import { setWebSocketComposerDraft } from '@/lib/shared/streaming/composerDrafts';
import {
  newTemplateId,
  nextTemplateName,
  type WebSocketMessageTemplate,
} from '@/lib/shared/streaming/messageTemplates';
import { useComposerDraftSync } from '@/lib/shared/streaming/useComposerDraftSync';
import { tabScopeItemId } from '@/store/lib/tabs';
import { useActiveTabField, useActiveTabId } from '@/store/selectors';

type SendFormat = WebSocketSendFormat;

const MESSAGE_FILTERS: ReadonlyArray<{ value: WebSocketMessageType | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'received', label: 'Received' },
  { value: 'system', label: 'System' },
];

const COMPOSE_PLACEHOLDER: Record<SendFormat, string> = {
  json: '{ "type": "ping" }',
  text: 'Enter message to send…',
  binary: 'Enter hex bytes (e.g., 48 65 6c 6c 6f)…',
};

function WebSocketClient() {
  const [message, setMessage] = useState('');
  const [sendFormat, setSendFormat] = useState<SendFormat>('json');
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  // null = auto (open while disconnected when something is set); boolean = user override.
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
  useConnectionStatusAnnouncements('WebSocket', connection?.status);
  const sendShortcut = useSendShortcut();
  sendShortcut.current = null;

  if (!connection || !activeConnectionId) {
    return (
      <div className="flex-1 flex items-center justify-center bg-transparent">
        <p className="text-sp-12 text-sp-muted">Preparing WebSocket connection…</p>
      </div>
    );
  }

  const isConnected = connection.status === 'connected';
  const isConnecting = connection.status === 'connecting' || connection.status === 'reconnecting';
  const isLive = isConnected || isConnecting;
  if (!isLive && connection.url) sendShortcut.current = () => void handleConnect();
  const configCount = webSocketOptionsCount(connection);
  const configOpen = configOpenOverride ?? (!isLive && configCount > 0);

  const handleConnect = async () => {
    setConfigOpenOverride(null); // the log takes the room once the session starts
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

  const log = (
    <StreamLog
      label="WebSocket messages"
      noun="message"
      columns={MESSAGE_COLUMNS}
      grid={MESSAGE_GRID}
      items={visibleMessages}
      total={connection.messages.length}
      droppedCount={connection.droppedCount}
      newCount={newCount}
      Row={WebSocketMessageRow}
      selectedId={selectedMessageId}
      onSelect={setSelectedMessageId}
      toolbar={
        <LogToolbar
          query={searchQuery}
          onQueryChange={setSearchQuery}
          filter={messageFilter}
          onFilterChange={setMessageFilter}
          filterOptions={MESSAGE_FILTERS}
          frozen={frozen}
          newCount={newCount}
          onFrozenChange={setFrozen}
          exportEntries={() => wsToLogEntries(filteredMessages)}
          exportName={wsExportName(connection.url)}
          exportMeta={{
            protocol: 'websocket',
            url: connection.url,
            protocols: connection.protocols,
          }}
          exportDisabled={connection.messages.length === 0}
          onClear={handleClearMessages}
          hasEntries={connection.messages.length > 0}
        >
          <MessageAssertionButton
            config={connection.frameAssertion}
            onChange={(config) => setFrameAssertion(activeConnectionId, config)}
          />
        </LogToolbar>
      }
    />
  );

  const detail = selectedMessage && (
    <LogDetail
      label="Selected message"
      onClose={() => setSelectedMessageId(null)}
      copyText={selectedPretty}
      meta={
        <>
          <span className={PHONE_ONLY}>{formatClockTime(selectedMessage.timestamp)}</span>
          <span className={PHONE_ONLY}>{selectedSize}</span>
        </>
      }
    >
      <MessageAssertionDetails result={selectedMessage.assertion} />
      <LogPayload>{selectedPretty}</LogPayload>
    </LogDetail>
  );

  const compose = (
    <ComposeBox
      live={isConnected}
      action="Send"
      onAction={handleSendMessage}
      disabled={!isConnected || !message.trim()}
      saved={
        templatesOpen && (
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
            describe={(t) => previewContent(t.body)}
          />
        )
      }
      options={
        <>
          <Segmented<SendFormat>
            size="sm"
            value={sendFormat}
            onChange={setSendFormat}
            ariaLabel="Send format"
            options={[
              { value: 'json', label: 'JSON' },
              { value: 'text', label: 'Text' },
              { value: 'binary', label: 'Binary' },
            ]}
          />
          <CountToggle
            label="Saved"
            count={templates.length}
            expanded={templatesOpen}
            onToggle={() => setTemplatesOpen(!templatesOpen)}
          />
        </>
      }
    >
      <ComposeTextarea
        label="Message to send"
        value={message}
        onChange={setMessage}
        onSend={handleSendMessage}
        placeholder={COMPOSE_PLACEHOLDER[sendFormat]}
        disabled={!isConnected}
      />
    </ComposeBox>
  );

  return (
    <div className="flex flex-1 flex-col gap-pane bg-transparent px-pane pb-pane pt-1 overflow-hidden short:overflow-y-auto">
      <cleartextGuard.Dialog />
      {/* Connection bar */}
      <Floater radius="pill" className="sp-target-bar flex items-center gap-2 px-2 h-11 shrink-0">
        <div className="sp-target-url flex-1 flex items-center gap-2 min-w-0">
          {isLive ? (
            <span className="truncate px-1.5 font-mono text-sp-13 text-sp-text">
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
          {connection.status === 'reconnecting' && (
            <ConnectionStatusBadge
              status={connection.status}
              attempt={connection.reconnectAttempts}
              maxAttempts={connection.maxReconnectAttempts}
              className="ml-auto"
              data-testid="websocket-status"
            />
          )}
        </div>
        <CountToggle
          label="Options"
          count={configCount}
          expanded={configOpen}
          onToggle={() => setConfigOpenOverride(!configOpen)}
        />
        <WebSocketCodeButton
          url={connection.url}
          protocols={connection.protocols}
          headers={connection.headers}
          sampleMessage={message}
        />
        {isConnected ? (
          <>
            <WsPingControl
              disabled={false}
              lastRttMs={connection.lastPingRttMs}
              onPing={(payload) => websocketManager.ping(activeConnectionId, payload)}
            />
            <WsDisconnectControl onDisconnect={handleDisconnect} />
          </>
        ) : (
          <PrimaryAction
            state={isConnecting ? 'busy' : 'idle'}
            label="Connect"
            icon={<Plug aria-hidden="true" />}
            shortcut={modLabel('↵')}
            onAction={() => void handleConnect()}
            onCancel={() => handleDisconnect()}
            busyLabel="Connecting…"
            disabled={!connection.url}
          />
        )}
      </Floater>

      <StreamSplit
        config={
          configOpen && (
            <WebSocketConnectionOptions
              key={activeConnectionId}
              connectionId={activeConnectionId}
              savedRequestId={savedRequestId}
              live={isLive}
            />
          )
        }
        log={<StreamPanes log={log} detail={detail} compose={compose} />}
      />
    </div>
  );
}

export default withErrorBoundary(WebSocketClient);
