import { Plug, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import {
  ConnectErrorBanner,
  DesktopOnlyPanel,
  useConnectAttemptError,
  useFrozenView,
} from '@/components/shared/messageLog/MessageLogControls';
import { StreamSplit } from '@/components/shared/StreamSplit';
import { VariableUrlInput } from '@/components/shared/VariableUrlInput';
import { Button } from '@/components/ui/button';
import {
  ConnectionStatusBadge,
  CountToggle,
  Floater,
  HelpTip,
  PrimaryAction,
  VariableText,
} from '@/components/ui/spatial';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MQTT_SECRET_LABELS, mqttManager, mqttSecretKey } from '@/features/mqtt/lib/mqttManager';
import { connectMqttWithVariables, resolveMqttText } from '@/features/mqtt/lib/mqttVariables';
import {
  type PublishInput,
  type PublishOptions,
  publishWithVariables,
} from '@/features/mqtt/lib/publishWithVariables';
import type { MqttSubscriptionOptions } from '@/features/mqtt/store/useMqttStore';
import { MQTT_SECRET_SENTINEL, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { putBrokerSecret, removeBrokerSecret } from '@/lib/shared/broker-secrets';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI } from '@/lib/shared/platform';
import { modLabel } from '@/lib/shared/shortcuts';
import { getActiveStreamingVariableScope } from '@/lib/shared/streaming/messageVariables';
import { useActiveTabId } from '@/store/selectors';
import { useMqttComposer } from '../hooks/useMqttComposer';
import { startMqttAssertionWatcher } from '../lib/mqttAssertions';
import { MqttCodeButton } from './MqttCodeDialog';
import { MqttConnectionForm, mqttOptionsCount } from './MqttConnectionForm';
import { MqttMessagesPanel } from './MqttMessagesPanel';
import { DEFAULT_PUBLISH_SETTINGS, type MqttPublishSettings } from './MqttPublishOptions';
import { type MqttPublishDraft, MqttPublishPanel } from './MqttPublishPanel';
import { MqttSubscriptionsPanel } from './MqttSubscriptionsPanel';

function MqttClient() {
  const isDesktop = hasCapability('mqtt.basic');
  const activeTabId = useActiveTabId();
  const connectionByTabId = useMqttStore((state) => state.connectionByTabId);
  const messageFilter = useMqttStore((state) => state.messageFilter);
  const searchQuery = useMqttStore((state) => state.searchQuery);
  const activeConnectionId = activeTabId ? (connectionByTabId[activeTabId] ?? null) : null;
  const connection = useMqttStore((state) =>
    activeConnectionId ? (state.connections[activeConnectionId] ?? null) : null
  );
  const {
    ensureConnectionForTab,
    removeConnection,
    updateConnection,
    updateTls,
    updateLwt,
    clearMessages,
    setMessageFilter,
    setSearchQuery,
    getFilteredMessages,
  } = useMqttStore(
    useShallow((state) => ({
      ensureConnectionForTab: state.ensureConnectionForTab,
      removeConnection: state.removeConnection,
      updateConnection: state.updateConnection,
      updateTls: state.updateTls,
      updateLwt: state.updateLwt,
      clearMessages: state.clearMessages,
      setMessageFilter: state.setMessageFilter,
      setSearchQuery: state.setSearchQuery,
      getFilteredMessages: state.getFilteredMessages,
    }))
  );

  useEffect(() => {
    startMqttAssertionWatcher(); // app-wide, idempotent: covers background tabs (#936)
    if (activeTabId && isDesktop) ensureConnectionForTab(activeTabId);
  }, [activeTabId, ensureConnectionForTab, isDesktop]);

  // Composer + credential drafts, seeded from / mirrored to collection presets (#984).
  const {
    passwordDraft,
    setPasswordDraft,
    passphraseDraft,
    setPassphraseDraft,
    pubTopic,
    setPubTopic,
    pubPayload,
    setPubPayload,
    pubQos,
    setPubQos,
    pubRetain,
    setPubRetain,
    subTopic,
    setSubTopic,
    subQos,
    setSubQos,
  } = useMqttComposer(activeConnectionId);
  const [publishSettings, setPublishSettings] =
    useState<MqttPublishSettings>(DEFAULT_PUBLISH_SETTINGS);
  const [subOptions, setSubOptions] = useState<MqttSubscriptionOptions>({});
  const [subIdentifier, setSubIdentifier] = useState<number | undefined>(undefined);
  /** requestId of the in-flight MQTT 5 request, if any. */
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);
  /** Why the last publish failed. */
  const [publishError, setPublishError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'publish' | 'subscribe'>('publish');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedMessageId(null);
    setPaused(false);
    setPendingRequestId(null);
    setPublishError(null);
    // MQTT 5 publish properties / subscription options are per broker: never
    // carry tab A's response topic, alias or correlation data onto broker B.
    setPublishSettings(DEFAULT_PUBLISH_SETTINGS);
    setSubOptions({});
    setSubIdentifier(undefined);
  }, [activeConnectionId]);

  const shownConnection = useRef(activeConnectionId);
  shownConnection.current = activeConnectionId;
  const connectionId = connection?.id;
  const connectionMessages = connection?.messages;
  const filteredMessages = useMemo(
    () => (connectionId ? getFilteredMessages(connectionId) : []),
    [connectionId, connectionMessages, getFilteredMessages, messageFilter, searchQuery]
  );
  // Shared freeze: a time cutoff, so search/filter still apply and "N new" shows.
  const { visible: visibleMessages, newCount } = useFrozenView(filteredMessages, paused);
  const connectError = useConnectAttemptError(connectionId, connectionMessages, connection?.status);
  useConnectionStatusAnnouncements('MQTT broker', connection?.status);
  const sendShortcut = useSendShortcut();
  sendShortcut.current = null;
  const { confirm: confirmDelete, DialogComponent: DeleteDialog } = useConfirmDialog({
    title: 'Delete MQTT connection?',
    description:
      'This disconnects from the broker and removes the connection with its subscriptions, templates and message log.',
    confirmText: 'Delete connection',
    variant: 'destructive',
  });
  const selectedMessage = useMemo(() => {
    if (!connectionMessages || !selectedMessageId) return null;
    return connectionMessages.find((message) => message.id === selectedMessageId) ?? null;
  }, [connectionMessages, selectedMessageId]);
  if (!isDesktop) return <DesktopOnlyPanel protocol="MQTT" />;

  const handleConnect = async (): Promise<void> => {
    if (!connection) return;
    setOptionsOpen(false); // the log takes the room once the session starts
    connectError.markAttempt();
    // Pinned before the secret writes are awaited: a tab switch meanwhile must
    // not resolve {{broker}} from another collection's scope.
    const scope = getActiveStreamingVariableScope();
    let next = connection;
    // Typed secrets become main-process handles; the connect IPC then carries
    // only the handle reference (ADR-0007).
    try {
      if (passwordDraft) {
        await putBrokerSecret(
          mqttSecretKey(connection.id, 'password'),
          passwordDraft,
          MQTT_SECRET_LABELS.password
        );
        updateConnection(connection.id, { password: MQTT_SECRET_SENTINEL });
        next = { ...next, password: MQTT_SECRET_SENTINEL };
        setPasswordDraft((shown) => (shown === passwordDraft ? '' : shown));
      }
      if (passphraseDraft) {
        await putBrokerSecret(
          mqttSecretKey(connection.id, 'tls-passphrase'),
          passphraseDraft,
          MQTT_SECRET_LABELS['tls-passphrase']
        );
        const tls = { ...(connection.tls ?? {}), passphrase: MQTT_SECRET_SENTINEL };
        updateTls(connection.id, tls);
        next = { ...next, tls };
        setPassphraseDraft((shown) => (shown === passphraseDraft ? '' : shown));
      }
    } catch (err) {
      const msg = `Could not store credentials securely: ${err instanceof Error ? err.message : err}`;
      useMqttStore.getState().addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      return;
    }
    // Broker URL, username, client id and last will may hold {{var}} tokens (#984, #890).
    await connectMqttWithVariables(next, scope);
  };

  const handleDisconnect = async (): Promise<void> => {
    if (connection) await mqttManager.disconnect(connection.id);
  };
  const handleDelete = async (): Promise<void> => {
    if (!connection) return;
    const id = connection.id;
    if (!(await confirmDelete())) return;
    // Close the broker session first so no listener outlives the connection.
    if (connection.status !== 'disconnected') {
      await Promise.resolve(mqttManager.disconnect(id)).catch(() => undefined);
    }
    removeConnection(id);
  };
  // {{var}} resolution, unresolved warnings and secret masking: publishWithVariables (#974).
  const publish = async (input: PublishInput, options?: PublishOptions): Promise<void> => {
    if (!connection || !input.topic) return;
    setPublishError(null);
    const result = await publishWithVariables(connection.id, input, undefined, options);
    if (!result.ok && !result.cancelled && shownConnection.current === connection.id) {
      setPublishError(result.error);
    }
  };
  const isV5 = connection?.protocolVersion === 5;
  const composerInput = (): PublishInput => ({
    topic: pubTopic,
    payload: pubPayload,
    qos: pubQos,
    retain: pubRetain,
    ...(isV5 && publishSettings.contentType ? { contentType: publishSettings.contentType } : {}),
    ...(isV5 && publishSettings.responseTopic
      ? { responseTopic: publishSettings.responseTopic }
      : {}),
  });
  const composerOptions = () => ({
    format: publishSettings.format,
    ...(isV5
      ? {
          messageExpiryInterval: publishSettings.messageExpiryInterval,
          payloadFormatIndicator: publishSettings.payloadFormatIndicator,
          topicAlias: publishSettings.topicAlias,
          correlationData: publishSettings.correlationData,
        }
      : {}),
  });
  const handlePublish = (): Promise<void> => publish(composerInput(), composerOptions());
  // MQTT 5 request/response (O-10): publish, then wait for the correlated reply.
  const handleRequest = async (): Promise<void> => {
    if (!connection || !pubTopic || pendingRequestId) return;
    const requestId = crypto.randomUUID();
    setPendingRequestId(requestId);
    try {
      const { topicAlias: _alias, ...options } = composerOptions();
      await publish(composerInput(), {
        ...options,
        request: { requestId, timeoutMs: publishSettings.requestTimeoutMs },
      });
    } finally {
      setPendingRequestId((current) => (current === requestId ? null : current));
    }
  };
  const handleCancelRequest = async (): Promise<void> => {
    if (connection && pendingRequestId) {
      await mqttManager.cancelRequest(connection.id, pendingRequestId);
    }
  };
  const handleSubscribe = async (): Promise<void> => {
    if (!connection || !subTopic.trim()) return;
    const options = Object.fromEntries(
      Object.entries(subOptions).filter(([, v]) => v !== undefined)
    ) as MqttSubscriptionOptions;
    await mqttManager.subscribe({
      connectionId: connection.id,
      topicFilter: resolveMqttText(connection.id, subTopic.trim()),
      qos: subQos,
      ...(isV5 && Object.keys(options).length > 0 ? { options } : {}),
      ...(isV5 && subIdentifier !== undefined ? { subscriptionIdentifier: subIdentifier } : {}),
    });
  };
  const handleUnsubscribe = async (topicFilter: string): Promise<void> => {
    if (connection) await mqttManager.unsubscribe(connection.id, topicFilter);
  };
  const pickTlsFile = async (field: 'caPath' | 'certPath' | 'keyPath'): Promise<void> => {
    if (!connection) return;
    const api = getElectronAPI();
    if (!api) return;
    const result = await api.dialog.openFile({
      filters: [
        { name: 'PEM or KEY', extensions: ['pem', 'crt', 'cer', 'key'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return;
    updateTls(connection.id, { ...(connection.tls ?? {}), [field]: result.filePaths[0] });
  };

  const handleAuthDataCommit = async (value: string): Promise<void> => {
    if (!connection) return;
    const key = mqttSecretKey(connection.id, 'auth-data');
    try {
      if (value) await putBrokerSecret(key, value, MQTT_SECRET_LABELS['auth-data']);
      else await removeBrokerSecret(key);
    } catch (err) {
      const msg = `Could not store auth data securely: ${err instanceof Error ? err.message : err}`;
      useMqttStore.getState().addMessage(connection.id, {
        direction: 'system',
        topic: '',
        payload: msg,
        qos: 0,
        retain: false,
        error: msg,
      });
      return;
    }
    const current = useMqttStore.getState().connections[connection.id]?.connectProperties ?? {};
    updateConnection(connection.id, {
      connectProperties: {
        ...current,
        authenticationData: value ? MQTT_SECRET_SENTINEL : undefined,
      },
    });
  };

  if (!connection) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
        <p className="text-sp-13 text-sp-muted">This tab has no MQTT connection.</p>
        {activeTabId && (
          <Button size="sm" onClick={() => ensureConnectionForTab(activeTabId)}>
            Create connection
          </Button>
        )}
        <DeleteDialog />
      </div>
    );
  }

  const isConnected = connection.status === 'connected';
  // Connect only from the idle state; reconnecting must retain one listener set.
  const canConnect = connection.status === 'disconnected';
  if (canConnect && connection.brokerUrl) sendShortcut.current = () => void handleConnect();
  const draft: MqttPublishDraft = {
    topic: pubTopic,
    payload: pubPayload,
    qos: pubQos,
    retain: pubRetain,
  };
  const handleDraftChange = (patch: Partial<MqttPublishDraft>): void => {
    if (patch.topic !== undefined) setPubTopic(patch.topic);
    if (patch.payload !== undefined) setPubPayload(patch.payload);
    if (patch.qos !== undefined) setPubQos(patch.qos);
    if (patch.retain !== undefined) setPubRetain(patch.retain);
  };

  const options = (
    <MqttConnectionForm
      key={connection.id}
      connection={connection}
      live={!canConnect}
      passwordDraft={passwordDraft}
      passphraseDraft={passphraseDraft}
      onPasswordDraftChange={setPasswordDraft}
      onPassphraseDraftChange={setPassphraseDraft}
      onPickTlsFile={pickTlsFile}
      onUpdateConnection={(patch) => updateConnection(connection.id, patch)}
      onUpdateLwt={(lwt) => updateLwt(connection.id, lwt)}
      onUpdateTls={(tls) => updateTls(connection.id, tls)}
      onAuthDataCommit={(value) => void handleAuthDataCommit(value)}
    />
  );

  const compose = (
    <Floater radius="panel" className="flex h-full flex-col overflow-hidden">
      <Tabs
        value={activeTab}
        onValueChange={(tab) => setActiveTab(tab === 'subscribe' ? 'subscribe' : 'publish')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList aria-label="Publish or subscribe" className="mx-3 mt-2 shrink-0 self-start">
          <TabsTrigger value="publish">Publish</TabsTrigger>
          <TabsTrigger value="subscribe">
            Subscribe
            {connection.subscriptions.length > 0 && ` (${connection.subscriptions.length})`}
          </TabsTrigger>
        </TabsList>
        <MqttPublishPanel
          connection={connection}
          draft={draft}
          onDraftChange={handleDraftChange}
          settings={publishSettings}
          onSettingsChange={setPublishSettings}
          onTemplatesChange={(templates) => updateConnection(connection.id, { templates })}
          error={publishError}
          requestPending={pendingRequestId !== null}
          onPublish={() => void handlePublish()}
          onPublishTemplate={(template) => void publish(template)}
          onRequest={() => void handleRequest()}
          onCancelRequest={() => void handleCancelRequest()}
        />
        <MqttSubscriptionsPanel
          isV5={isV5}
          subOptions={subOptions}
          onSubOptionsChange={setSubOptions}
          subIdentifier={subIdentifier}
          onSubIdentifierChange={setSubIdentifier}
          isConnected={isConnected}
          onSubscribe={handleSubscribe}
          onUnsubscribe={handleUnsubscribe}
          onSubQosChange={setSubQos}
          onSubTopicChange={setSubTopic}
          subQos={subQos}
          subTopic={subTopic}
          subscriptions={connection.subscriptions}
        />
      </Tabs>
    </Floater>
  );

  return (
    <div className="flex flex-1 flex-col gap-pane overflow-hidden px-pane pb-pane pt-1 short:overflow-y-auto">
      <Floater
        radius="pill"
        className="sp-target-bar sp-target-bar-dense flex h-11 shrink-0 items-center gap-2 px-2"
      >
        <div className="sp-target-url flex min-w-0 flex-1 items-center gap-1">
          {canConnect ? (
            <>
              <VariableUrlInput
                value={connection.brokerUrl}
                onValueChange={(brokerUrl) => updateConnection(connection.id, { brokerUrl })}
                variableScope="request"
                placeholder="mqtt://localhost:1883"
                aria-label="MQTT broker URL"
                className="h-7 flex-1"
                textClassName="px-1.5 text-sp-13 placeholder:italic"
              />
              <HelpTip label="Broker URL">
                Use mqtt:// or ws://, or mqtts:// or wss:// for TLS. A WebSocket URL can include a
                path.
              </HelpTip>
            </>
          ) : (
            <span className="truncate px-1.5 font-mono text-sp-13 text-sp-text">
              <VariableText text={connection.brokerUrl} />
            </span>
          )}
          {connection.status === 'reconnecting' && (
            <ConnectionStatusBadge
              status={connection.status}
              className="ml-auto"
              data-testid="mqtt-status"
            />
          )}
        </div>
        <CountToggle
          label="Options"
          count={mqttOptionsCount(connection)}
          expanded={optionsOpen}
          onToggle={() => setOptionsOpen(!optionsOpen)}
        />
        <MqttCodeButton connection={connection} sample={draft} />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void handleDelete()}
          title="Delete connection"
          aria-label="Delete connection"
          className="h-7 w-7 rounded-sp-btn p-0"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
        <PrimaryAction
          state={isConnected ? 'live' : canConnect ? 'idle' : 'busy'}
          label="Connect"
          icon={<Plug aria-hidden="true" />}
          shortcut={modLabel('↵')}
          onAction={() => void handleConnect()}
          onCancel={() => void handleDisconnect()}
          onDisconnect={() => void handleDisconnect()}
          busyLabel="Connecting…"
          disabled={!connection.brokerUrl}
        />
      </Floater>
      <ConnectErrorBanner error={connectError.error} />
      <DeleteDialog />
      <StreamSplit
        config={optionsOpen && options}
        log={
          <MqttMessagesPanel
            connection={connection}
            messageFilter={messageFilter}
            onClearMessages={() => clearMessages(connection.id)}
            onMessageFilterChange={setMessageFilter}
            onSearchQueryChange={setSearchQuery}
            onSelectMessage={setSelectedMessageId}
            frozen={paused}
            onFrozenChange={setPaused}
            newCount={newCount}
            searchQuery={searchQuery}
            selectedMessage={selectedMessage}
            filteredMessages={filteredMessages}
            visibleMessages={visibleMessages}
            compose={compose}
          />
        }
      />
    </div>
  );
}

export default withErrorBoundary(MqttClient);
