import { Plug } from 'lucide-react';
import { useDeferredValue, useEffect, useId, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import { ComposeBox, ComposeTextarea } from '@/components/shared/messageLog/ComposeBox';
import { LogDetail, LogPayload, PHONE_ONLY } from '@/components/shared/messageLog/LogParts';
import { MessageAssertionDetails } from '@/components/shared/messageLog/MessageAssertionControls';
import { LogToolbar, useFrozenView } from '@/components/shared/messageLog/MessageLogControls';
import { StreamLog } from '@/components/shared/messageLog/StreamLog';
import { MessageTemplateList } from '@/components/shared/messageTemplates/MessageTemplateList';
import { StreamPanes, StreamSplit } from '@/components/shared/StreamSplit';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Input } from '@/components/ui/input';
import {
  ConnectionStatusBadge,
  CountToggle,
  Floater,
  PrimaryAction,
  VariableText,
} from '@/components/ui/spatial';
import {
  SocketIOAckReply,
  SocketIOEmitOptionsMenu,
} from '@/features/socketio/components/SocketIOAckControls';
import { SocketIOCodeButton } from '@/features/socketio/components/SocketIOCodeDialog';
import {
  countConfiguredOptions,
  SocketIOConnectionOptions,
} from '@/features/socketio/components/SocketIOConnectionOptions';
import {
  formatArgs,
  SocketIOEventAssertionButton,
} from '@/features/socketio/components/SocketIOEventParts';
import {
  EVENT_COLUMNS,
  EVENT_GRID,
  SocketIOEventRow,
} from '@/features/socketio/components/SocketIOEventRow';
import { connectWithVariables } from '@/features/socketio/lib/connectWithVariables';
import { type EmitInput, emitWithVariables } from '@/features/socketio/lib/emitWithVariables';
import { startEventAssertionWatcher } from '@/features/socketio/lib/eventAssertions';
import { filterSocketIOEvents } from '@/features/socketio/lib/eventFilter';
import { parseAuthJson } from '@/features/socketio/lib/socketioAuth';
import {
  socketioExportName,
  socketioToLogEntries,
} from '@/features/socketio/lib/socketioLogExport';
import { socketioManager } from '@/features/socketio/lib/socketioManager';
import { socketIoDraftOf } from '@/features/socketio/lib/socketioPreset';
import {
  SOCKETIO_CONNECTION_OPTION_DEFAULTS,
  type SocketIOEventFilter,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { useCleartextCredentialsGuard } from '@/hooks/useCleartextCredentialsGuard';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { formatClockTime } from '@/lib/shared/console-format';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { modLabel } from '@/lib/shared/shortcuts';
import { setSocketIoComposerDraft } from '@/lib/shared/streaming/composerDrafts';
import {
  newTemplateId,
  nextTemplateName,
  type SocketIOEmitTemplate,
} from '@/lib/shared/streaming/messageTemplates';
import {
  getActiveStreamingVariableScope,
  resolveStreamingText,
} from '@/lib/shared/streaming/messageVariables';
import { useComposerDraftSync } from '@/lib/shared/streaming/useComposerDraftSync';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { useActiveTabId } from '@/store/selectors';

const EVENT_FILTERS: ReadonlyArray<{ value: SocketIOEventFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'received', label: 'Received' },
  { value: 'system', label: 'System' },
  { value: 'ack', label: 'Acks' },
];

function SocketIOClient() {
  const activeTabId = useActiveTabId();
  const connectionByTabId = useSocketIOStore((s) => s.connectionByTabId);
  const activeConnectionId = activeTabId ? (connectionByTabId[activeTabId] ?? null) : null;
  const connection = useSocketIOStore((s) =>
    activeConnectionId ? (s.connections[activeConnectionId] ?? null) : null
  );
  const eventFilter = useSocketIOStore((s) => s.eventFilter);
  const searchQuery = useSocketIOStore((s) => s.searchQuery);
  const {
    ensureConnectionForTab,
    updateConnectionField,
    clearEvents,
    setEventFilter,
    setSearchQuery,
  } = useSocketIOStore(
    useShallow((s) => ({
      ensureConnectionForTab: s.ensureConnectionForTab,
      updateConnectionField: s.updateConnectionField,
      clearEvents: s.clearEvents,
      setEventFilter: s.setEventFilter,
      setSearchQuery: s.setSearchQuery,
    }))
  );

  const namespaceId = useId();
  const [emitEventName, setEmitEventName] = useState('message');
  const [emitArgsText, setEmitArgsText] = useState('"hello"');
  const [emitError, setEmitError] = useState<string | null>(null);
  const [requestAck, setRequestAck] = useState(false);
  // Composer ⇄ draft map: an opened collection item seeds it; Save to
  // Collection reads it (#1209).
  useComposerDraftSync(
    activeConnectionId,
    { eventName: emitEventName, args: emitArgsText, ack: requestAck },
    socketIoDraftOf,
    setSocketIoComposerDraft,
    (draft) => {
      setEmitEventName(draft.eventName);
      setEmitArgsText(draft.args);
      setRequestAck(draft.ack);
    },
    { eventName: 'message', args: '"hello"', ack: false }
  );
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const cleartextGuard = useCleartextCredentialsGuard();
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  // null = auto (open while disconnected when something is set); boolean = user override.
  const [configOpenOverride, setConfigOpenOverride] = useState<boolean | null>(null);

  useEffect(() => {
    startEventAssertionWatcher(); // app-wide, idempotent: covers background tabs (#936)
    if (activeTabId) ensureConnectionForTab(activeTabId);
  }, [activeTabId, ensureConnectionForTab]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredEvents = useMemo(
    () =>
      connection ? filterSocketIOEvents(connection.events, eventFilter, deferredSearchQuery) : [],
    [connection, eventFilter, deferredSearchQuery]
  );

  const { visible: visibleEvents, newCount } = useFrozenView(filteredEvents, frozen);

  useConnectionStatusAnnouncements('Socket.IO', connection?.status);
  const sendShortcut = useSendShortcut();
  sendShortcut.current = null;

  if (!connection || !activeConnectionId) {
    return (
      <div className="flex flex-1 items-center justify-center bg-transparent p-8">
        <p className="text-sp-12 text-sp-muted">Preparing Socket.IO connection…</p>
      </div>
    );
  }

  const isConnected = connection.status === 'connected';
  const isConnecting = connection.status === 'connecting' || connection.status === 'reconnecting';
  const isLive = isConnected || isConnecting;
  if (!isLive && connection.url) sendShortcut.current = () => void handleConnect();
  const configCount = countConfiguredOptions(connection);
  const configOpen = configOpenOverride ?? (!isLive && configCount > 0);

  // Resolves {{var}} in the URL / JSON auth for the live connection only —
  // the stored template is never overwritten (SIO-2).
  const handleConnect = async () => {
    setConfigOpenOverride(null); // the log takes the room once the session starts
    // Pinned before the awaited cleartext confirm: a tab switch while the dialog
    // is open must not resolve {{vars}} from another collection's scope.
    const scope = getActiveStreamingVariableScope();
    const resolvedUrl = resolveStreamingText(connection.url, scope).wire;
    // ws:// / http:// would carry the auth payload / credential headers in cleartext (#898).
    const jsonAuth = connection.authMode === 'json' ? parseAuthJson(connection.authJson) : null;
    const creds = {
      headers: {
        ...keyValuePairsToRecord(connection.query),
        ...keyValuePairsToRecord(connection.extraHeaders),
      },
      // Unparseable JSON still counts as a credential payload; connect rejects it later.
      authPayload: jsonAuth
        ? jsonAuth.ok
          ? jsonAuth.auth
          : { json: connection.authJson }
        : keyValuePairsToRecord(connection.auth),
    };
    if (cleartextGuard.needsConfirm(resolvedUrl, creds) && !(await cleartextGuard.confirm()))
      return;
    connectWithVariables(activeConnectionId, scope);
  };

  const handleDisconnect = () => {
    socketioManager.disconnect(activeConnectionId);
  };

  // {{var}} resolution, unresolved warnings and secret masking: emitWithVariables (#974).
  const emitOptions = connection.emitOptions ?? SOCKETIO_CONNECTION_OPTION_DEFAULTS.emitOptions;
  const emitInput = (input: EmitInput) => {
    const out = emitWithVariables(activeConnectionId, { ...input, options: emitOptions });
    setEmitError(out.ok ? null : out.error);
  };
  const handleEmit = () =>
    emitInput({ eventName: emitEventName, args: emitArgsText, ack: requestAck });
  const templates = connection.templates ?? [];
  const createTemplate = (): SocketIOEmitTemplate | null =>
    emitEventName.trim()
      ? {
          id: newTemplateId(),
          name: nextTemplateName(templates, 'Emit'),
          eventName: emitEventName,
          args: emitArgsText,
          ack: requestAck,
        }
      : null;

  const handleClear = () => {
    clearEvents(activeConnectionId);
    setSelectedEventId(null);
  };

  const selectedEvent =
    (selectedEventId && connection.events.find((e) => e.id === selectedEventId)) || null;

  // Unlimited reconnection (Infinity / 0) shows the attempt alone.
  const maxReconnectAttempts =
    connection.reconnectionAttempts > 0 && Number.isFinite(connection.reconnectionAttempts)
      ? connection.reconnectionAttempts
      : undefined;

  const log = (
    <StreamLog
      label="Socket.IO events"
      noun="event"
      columns={EVENT_COLUMNS}
      grid={EVENT_GRID}
      items={visibleEvents}
      total={connection.events.length}
      droppedCount={connection.droppedCount}
      newCount={newCount}
      Row={SocketIOEventRow}
      selectedId={selectedEventId}
      onSelect={setSelectedEventId}
      toolbar={
        <LogToolbar
          noun="event"
          query={searchQuery}
          onQueryChange={setSearchQuery}
          filter={eventFilter}
          onFilterChange={setEventFilter}
          filterOptions={EVENT_FILTERS}
          frozen={frozen}
          newCount={newCount}
          onFrozenChange={setFrozen}
          exportEntries={() => socketioToLogEntries(filteredEvents)}
          exportName={socketioExportName(connection.url)}
          exportMeta={{ protocol: 'socket.io', url: connection.url }}
          exportDisabled={connection.events.length === 0}
          onClear={handleClear}
          hasEntries={connection.events.length > 0}
        >
          <SocketIOEventAssertionButton connection={connection} />
        </LogToolbar>
      }
    />
  );

  const detail = selectedEvent && (
    <LogDetail
      label="Selected event"
      onClose={() => setSelectedEventId(null)}
      copyText={formatArgs(selectedEvent.args)}
      meta={
        <>
          <span className="min-w-0 truncate font-mono text-sp-text">{selectedEvent.eventName}</span>
          <span className={PHONE_ONLY}>{formatClockTime(selectedEvent.timestamp)}</span>
        </>
      }
      footer={
        selectedEvent.serverAckId && (
          <SocketIOAckReply
            key={selectedEvent.id}
            connectionId={activeConnectionId}
            event={selectedEvent}
            isConnected={isConnected}
          />
        )
      }
    >
      <MessageAssertionDetails result={selectedEvent.assertion} />
      <LogPayload>{formatArgs(selectedEvent.args) || '(no arguments)'}</LogPayload>
    </LogDetail>
  );

  const compose = (
    <ComposeBox
      live={isConnected}
      action="Emit"
      onAction={handleEmit}
      disabled={!isConnected || !emitEventName.trim()}
      saved={
        templatesOpen && (
          <MessageTemplateList<SocketIOEmitTemplate>
            templates={templates}
            onChange={(next) => updateConnectionField(activeConnectionId, 'templates', next)}
            onLoad={(t) => {
              setEmitEventName(t.eventName);
              setEmitArgsText(t.args);
              setRequestAck(t.ack);
            }}
            onSend={(t) => emitInput({ eventName: t.eventName, args: t.args, ack: t.ack })}
            createFromComposer={createTemplate}
            canSend={isConnected}
            describe={(t) => `${t.eventName} ${t.args}`}
            noun="event"
          />
        )
      }
      options={
        <>
          <SocketIOEmitOptionsMenu
            connectionId={activeConnectionId}
            options={emitOptions}
            requestAck={requestAck}
            onRequestAckChange={setRequestAck}
          />
          <CountToggle
            label="Saved"
            count={templates.length}
            expanded={templatesOpen}
            onToggle={() => setTemplatesOpen(!templatesOpen)}
          />
          {emitError && (
            <p role="alert" className="min-w-0 text-sp-12 text-danger">
              JSON error: {emitError}
            </p>
          )}
        </>
      }
    >
      <input
        value={emitEventName}
        onChange={(e) => setEmitEventName(e.target.value)}
        placeholder="Event name"
        disabled={!isConnected}
        aria-label="Event name"
        className="h-9 shrink-0 bg-transparent px-3 font-mono text-sp-12 text-sp-text outline-none placeholder:text-sp-dim focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sp-accent disabled:opacity-50"
      />
      <ComposeTextarea
        label="Emit arguments (JSON)"
        value={emitArgsText}
        onChange={setEmitArgsText}
        onSend={handleEmit}
        placeholder='JSON value or array, e.g. "hello" or [{"id":1},"text"]'
        disabled={!isConnected}
      />
    </ComposeBox>
  );

  return (
    <div className="flex flex-1 flex-col gap-pane bg-transparent px-pane pb-pane pt-1 overflow-hidden short:overflow-y-auto">
      <cleartextGuard.Dialog />
      {/* Connection bar */}
      <Floater
        radius="pill"
        className="sp-target-bar sp-target-bar-dense flex items-center gap-2 px-2 h-11 shrink-0"
      >
        <div className="sp-target-url flex-1 flex items-center gap-2 min-w-0">
          {isLive ? (
            <span className="truncate px-1.5 font-mono text-sp-13 text-sp-text">
              <VariableText text={`${connection.url}${connection.namespace}`} />
            </span>
          ) : (
            <>
              <VariableUrlInput
                value={connection.url}
                onValueChange={(url) => updateConnectionField(activeConnectionId, 'url', url)}
                variableScope="request"
                placeholder={ECHO_URLS.socketio}
                aria-label="Socket.IO server URL"
                className="h-7 flex-1"
                textClassName="px-1.5 text-sp-13 placeholder:italic"
              />
              <label htmlFor={namespaceId} className="sp-label shrink-0">
                Namespace
              </label>
              <Input
                id={namespaceId}
                value={connection.namespace}
                onChange={(e) =>
                  updateConnectionField(activeConnectionId, 'namespace', e.target.value || '/')
                }
                placeholder="/"
                className="h-7 w-24 px-2 font-mono text-sp-12"
              />
            </>
          )}
          {connection.status === 'reconnecting' && (
            <ConnectionStatusBadge
              status={connection.status}
              attempt={connection.reconnectAttemptCount}
              {...(maxReconnectAttempts !== undefined ? { maxAttempts: maxReconnectAttempts } : {})}
              className="ml-auto"
              data-testid="socketio-status"
            />
          )}
        </div>
        <CountToggle
          label="Options"
          count={configCount}
          expanded={configOpen}
          onToggle={() => setConfigOpenOverride(!configOpen)}
        />
        <SocketIOCodeButton connection={connection} eventName={emitEventName} args={emitArgsText} />
        <PrimaryAction
          state={isConnected ? 'live' : isConnecting ? 'busy' : 'idle'}
          label="Connect"
          icon={<Plug aria-hidden="true" />}
          shortcut={modLabel('↵')}
          onAction={() => void handleConnect()}
          onCancel={handleDisconnect}
          onDisconnect={handleDisconnect}
          busyLabel="Connecting…"
          disabled={!connection.url}
        />
      </Floater>

      <StreamSplit
        config={
          configOpen && (
            <SocketIOConnectionOptions key={connection.id} connection={connection} live={isLive} />
          )
        }
        log={<StreamPanes log={log} detail={detail} compose={compose} />}
      />
    </div>
  );
}

export default withErrorBoundary(
  SocketIOClient,
  <div className="flex flex-1 items-center justify-center bg-transparent p-8 text-sm text-sp-muted">
    The Socket.IO client stopped working. Close this tab and open it again.
  </div>
);
