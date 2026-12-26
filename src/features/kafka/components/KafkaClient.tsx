import { Plug, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useConnectionStatusAnnouncements } from '@/components/shared/AriaLiveAnnouncer';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import { withErrorBoundary } from '@/components/shared/ErrorBoundary';
import {
  ConnectErrorBanner,
  DesktopOnlyPanel,
  useConnectAttemptError,
} from '@/components/shared/messageLog/MessageLogControls';
import { MessageTemplateList } from '@/components/shared/messageTemplates/MessageTemplateList';
import { StreamSplit } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { CountToggle, Floater, PrimaryAction, VariableText } from '@/components/ui/spatial';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { startKafkaAssertionWatcher } from '@/features/kafka/lib/kafkaAssertions';
import { isValidManualOffset } from '@/features/kafka/lib/kafkaConsumerValidation';
import { type KafkaSubjectSelection, kafkaManager } from '@/features/kafka/lib/kafkaManager';
import { kafkaDraftOf } from '@/features/kafka/lib/kafkaPreset';
import {
  validateJsonPayload,
  validateKafkaHeaders,
  validateOptionalSchemaId,
} from '@/features/kafka/lib/kafkaProducerValidation';
import {
  produceWithVariables,
  resolveKafkaList,
  warnUnresolved,
} from '@/features/kafka/lib/kafkaVariables';
import { setKafkaConsumerPaused } from '@/features/kafka/lib/partitionControl';
import { useSendShortcut } from '@/hooks/useSendShortcut';
import { modLabel } from '@/lib/shared/shortcuts';
import { setKafkaProduceDraft } from '@/lib/shared/streaming/composerDrafts';
import { newTemplateId, nextTemplateName } from '@/lib/shared/streaming/messageTemplates';
import { useKafkaConnection } from '../hooks/useKafkaConnection';
import type { KafkaProduceTemplate } from '../lib/kafkaTemplates';
import { KafkaAdminPanel } from './KafkaAdminPanel';
import { KafkaCodeButton } from './KafkaCodeDialog';
import { KafkaConnectionForm } from './KafkaConnectionForm';
import { type ConsumeMode, KafkaConsumerPanel } from './KafkaConsumerPanel';
import { KafkaMessagesPanel } from './KafkaMessagesPanel';
import {
  KafkaProducerPanel,
  type ProducePayloadMode,
  type ProducerMode,
} from './KafkaProducerPanel';
import { KAFKA_BROKER_FIELD_ID, kafkaOptionsCount } from './shared';

interface ProduceDraft {
  key: string;
  keyEncoding: ProducePayloadMode;
  value: string;
  valueEncoding: ProducePayloadMode;
  tombstone: boolean;
  headers: Array<{ id: string; key: string; value: string; enabled: boolean }>;
  partition: string;
}

export function KafkaClient() {
  const kafkaConnection = useKafkaConnection();
  const {
    isDesktop,
    activeTabId,
    activeConnectionId,
    connection,
    ensureConnectionForTab,
    removeConnection,
    updateConnection,
    updateConsumer,
  } = kafkaConnection;
  const [activeTab, setActiveTab] = useState<'produce' | 'consume'>('produce');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [consumeMode, setConsumeMode] = useState<ConsumeMode>('committed');
  const [topicDraft, setTopicDraft] = useState('');
  const [offsetPartition, setOffsetPartition] = useState('0');
  const [offsetValue, setOffsetValue] = useState('0');
  const [timestampDraft, setTimestampDraft] = useState('');
  const [produceKey, setProduceKey] = useState('');
  const [produceKeyEncoding, setProduceKeyEncoding] = useState<ProducePayloadMode>('utf8');
  const [produceValue, setProduceValue] = useState('');
  const [produceTombstone, setProduceTombstone] = useState(false);
  const [produceValueEncoding, setProduceValueEncoding] = useState<ProducePayloadMode>('utf8');
  const [produceHeaders, setProduceHeaders] = useState<
    Array<{ id: string; key: string; value: string; enabled: boolean }>
  >([]);
  const [producePartition, setProducePartition] = useState('');
  const [produceSchemaId, setProduceSchemaId] = useState('');
  const [produceKeySchemaId, setProduceKeySchemaId] = useState('');
  const [produceValueSubject, setProduceValueSubject] = useState<KafkaSubjectSelection | null>(
    null
  );
  const [produceKeySubject, setProduceKeySubject] = useState<KafkaSubjectSelection | null>(null);
  // Held here with the draft above: opening Admin takes the produce panel away.
  const [producerMode, setProducerMode] = useState<ProducerMode>('single');
  const [recordsJson, setRecordsJson] = useState('[]');
  const [produceError, setProduceError] = useState<string | null>(null);
  useConnectionStatusAnnouncements('Kafka cluster', connection?.status);
  const sendShortcut = useSendShortcut();
  sendShortcut.current = null;
  // App-wide, idempotent: record assertions keep running for background tabs (#936).
  useEffect(() => {
    startKafkaAssertionWatcher();
  }, []);
  const connectError = useConnectAttemptError(
    connection?.id,
    connection?.messages,
    connection?.status
  );
  const { confirm: confirmDelete, DialogComponent: DeleteDialog } = useConfirmDialog({
    title: 'Delete Kafka connection?',
    description:
      'This disconnects from the cluster and removes the connection with its settings and message log.',
    confirmText: 'Delete connection',
    variant: 'destructive',
  });
  /** Brokers are a list, so the target bar opens their field in Options. */
  const editBrokers = (): void => {
    setOptionsOpen(true);
    requestAnimationFrame(() => document.getElementById(KAFKA_BROKER_FIELD_ID)?.focus());
  };
  const handleConnect = (): void => {
    setOptionsOpen(false); // the log takes the room once the session starts
    connectError.markAttempt();
    void kafkaConnection.connect();
  };
  const handleDelete = async (): Promise<void> => {
    if (!connection) return;
    const id = connection.id;
    if (!(await confirmDelete())) return;
    // Close the client first so no consumer outlives the connection.
    if (connection.status !== 'disconnected') {
      await Promise.resolve(kafkaConnection.disconnect()).catch(() => undefined);
    }
    removeConnection(id);
  };

  useEffect(() => {
    setPaused(false);
    setConsumeMode('committed');
    setTopicDraft('');
    setTimestampDraft('');
    // A collection preset (#984) seeds the draft before the panel mounts.
    const seed = kafkaDraftOf(activeConnectionId);
    setProduceKey(seed?.key ?? '');
    setProduceKeyEncoding(seed?.keyEncoding ?? 'utf8');
    setProduceValue(seed?.value ?? '');
    setProduceTombstone(false);
    setProduceValueEncoding(seed?.valueEncoding ?? 'utf8');
    setProduceHeaders(seed?.headers ?? []);
    setProducePartition(seed?.partition ?? '');
    setProduceValueSubject(null);
    setProduceKeySubject(null);
    // Schema ids belong to one cluster's registry; never carry them to another tab.
    setProduceSchemaId('');
    setProduceKeySchemaId('');
    setOffsetPartition('0');
    setOffsetValue('0');
    setProduceError(null);
  }, [activeConnectionId]);

  // Mirror the produce draft so Save to Collection can capture it (#984). The
  // first commit after a connection switch still holds the previous
  // connection's draft, so it is skipped rather than written under the new id.
  const connectionId = connection?.id;
  const mirroredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!connectionId) return;
    if (mirroredFor.current !== connectionId) {
      mirroredFor.current = connectionId;
      return;
    }
    setKafkaProduceDraft(connectionId, {
      key: produceKey,
      keyEncoding: produceKeyEncoding,
      value: produceValue,
      valueEncoding: produceValueEncoding,
      headers: produceHeaders,
      partition: producePartition,
    });
  }, [
    connectionId,
    produceKey,
    produceKeyEncoding,
    produceValue,
    produceValueEncoding,
    produceHeaders,
    producePartition,
  ]);

  // `connectionId` is a trigger: two connections can share a mode, and the reset
  // above has just put the picker back to 'committed'.
  const consumerMode = connection?.consumer.mode;
  useEffect(() => {
    if (!connectionId || !consumerMode) return;
    setConsumeMode(
      consumerMode === 'manual'
        ? 'from-offset'
        : consumerMode === 'timestamp'
          ? 'from-timestamp'
          : consumerMode
    );
  }, [connectionId, consumerMode]);

  if (!isDesktop) return <DesktopOnlyPanel protocol="Kafka" />;

  const produceDraft = async (d: ProduceDraft): Promise<void> => {
    if (!connection?.defaultTopic) return;
    const valueSchema = connection.registry
      ? validateOptionalSchemaId(produceSchemaId, 'Value')
      : { valid: true as const, value: undefined };
    const keySchema = connection.registry
      ? validateOptionalSchemaId(produceKeySchemaId, 'Key')
      : { valid: true as const, value: undefined };
    if (!valueSchema.valid) {
      setProduceError(valueSchema.error);
      return;
    }
    if (!keySchema.valid) {
      setProduceError(keySchema.error);
      return;
    }
    if (!d.tombstone && d.valueEncoding === 'json') {
      const json = validateJsonPayload(d.value, 'Value');
      if (!json.valid) {
        setProduceError(json.error);
        return;
      }
    }
    if (d.key && d.keyEncoding === 'json') {
      const json = validateJsonPayload(d.key, 'Key');
      if (!json.valid) {
        setProduceError(json.error);
        return;
      }
    }
    const valueSubject = connection.registry ? produceValueSubject : null;
    const keySubject = connection.registry ? produceKeySubject : null;
    if (d.valueEncoding === 'base64' && (valueSchema.value !== undefined || valueSubject)) {
      setProduceError('A Base64 value cannot also use a Schema Registry schema.');
      return;
    }
    if (d.keyEncoding === 'base64' && (keySchema.value !== undefined || keySubject)) {
      setProduceError('A Base64 key cannot also use a Schema Registry schema.');
      return;
    }
    const headers = validateKafkaHeaders(d.headers);
    if (!headers.valid) {
      setProduceError(headers.error);
      return;
    }
    const partition = d.partition.trim() ? Number(d.partition) : undefined;
    if (partition !== undefined && (!Number.isSafeInteger(partition) || partition < 0)) {
      setProduceError('Partition must be a non-negative safe integer.');
      return;
    }
    setProduceError(null);
    // {{var}} resolution + secret masking at send time (#984).
    const result = await produceWithVariables(
      {
        connectionId: connection.id,
        topic: connection.defaultTopic,
        ...(d.key ? { key: d.key } : {}),
        ...(d.key ? { keyEncoding: d.keyEncoding === 'base64' ? 'base64' : 'utf8' } : {}),
        value: d.tombstone ? null : d.value,
        valueEncoding: d.valueEncoding === 'base64' ? 'base64' : 'utf8',
        acks: connection.acks,
        ...(connection.compression !== 'none' ? { compression: connection.compression } : {}),
        ...(Object.keys(headers.value).length > 0 ? { headers: headers.value } : {}),
        ...(partition !== undefined ? { partition } : {}),
        ...(valueSchema.value !== undefined ? { valueSchemaId: valueSchema.value } : {}),
        ...(keySchema.value !== undefined ? { keySchemaId: keySchema.value } : {}),
        ...(valueSubject ? { valueSubject } : {}),
        ...(keySubject ? { keySubject } : {}),
      },
      { json: d.valueEncoding === 'json', keyJson: d.keyEncoding === 'json' }
    );
    // The payload stays in the composer: it is the preset's template (#984).
    if (!result.ok) setProduceError(result.error);
  };
  const handleProduce = (): Promise<void> =>
    produceDraft({
      key: produceKey,
      keyEncoding: produceKeyEncoding,
      value: produceValue,
      valueEncoding: produceValueEncoding,
      tombstone: produceTombstone,
      headers: produceHeaders,
      partition: producePartition,
    });
  const templates = connection?.templates ?? [];
  const createTemplate = (): KafkaProduceTemplate | null =>
    connection
      ? {
          id: newTemplateId(),
          name: nextTemplateName(templates, 'Message'),
          key: produceKey,
          keyEncoding: produceKeyEncoding,
          value: produceValue,
          valueEncoding: produceValueEncoding,
          tombstone: produceTombstone,
          headers: produceHeaders
            .filter((h) => h.enabled && h.key)
            .map(({ key, value }) => ({ key, value })),
          partition: producePartition,
        }
      : null;
  const loadTemplate = (t: KafkaProduceTemplate): void => {
    setProduceKey(t.key);
    setProduceKeyEncoding(t.keyEncoding);
    setProduceValue(t.value);
    setProduceValueEncoding(t.valueEncoding);
    setProduceTombstone(t.tombstone);
    setProduceHeaders(
      t.headers.map((h) => ({ id: newTemplateId(), key: h.key, value: h.value, enabled: true }))
    );
    setProducePartition(t.partition);
  };
  const sendTemplate = (t: KafkaProduceTemplate): Promise<void> =>
    produceDraft({
      ...t,
      headers: t.headers.map((h, i) => ({
        id: String(i),
        key: h.key,
        value: h.value,
        enabled: true,
      })),
    });
  const handleConsumeModeChange = (mode: ConsumeMode): void => {
    setConsumeMode(mode);
    if (!connection) return;
    updateConsumer(connection.id, {
      mode: mode === 'from-offset' ? 'manual' : mode === 'from-timestamp' ? 'timestamp' : mode,
      fromBeginning: mode === 'earliest',
    });
  };
  const handleSubscribe = async (): Promise<void> => {
    if (!connection || connection.consumer.topics.length === 0) return;
    const useManual = consumeMode === 'from-offset';
    const useTimestamp = consumeMode === 'from-timestamp';
    const offsetsValid = useManual && isValidManualOffset(offsetPartition, offsetValue);
    const timestampMs = useTimestamp ? new Date(timestampDraft).getTime() : NaN;
    const mode = useManual ? 'manual' : useTimestamp ? 'timestamp' : consumeMode;
    const topics = resolveKafkaList(connection.consumer.topics);
    const groupId = resolveKafkaList([connection.consumer.groupId]);
    warnUnresolved(connection.id, '', [...new Set([...topics.unresolved, ...groupId.unresolved])]);
    await kafkaManager.subscribe({
      connectionId: connection.id,
      groupId: groupId.values[0] ?? connection.consumer.groupId,
      topics: topics.values,
      // Keep the {{var}} templates in the persisted consumer state (#984).
      stored: { groupId: connection.consumer.groupId, topics: connection.consumer.topics },
      fromBeginning: connection.consumer.fromBeginning,
      mode,
      ...(offsetsValid
        ? {
            offsets: topics.values.map((topic) => ({
              topic,
              partition: Number(offsetPartition),
              offset: offsetValue.trim(),
            })),
          }
        : {}),
      ...(useTimestamp && !Number.isNaN(timestampMs) ? { timestamp: String(timestampMs) } : {}),
    });
  };
  const handleAddTopic = (): void => {
    if (!connection || !topicDraft.trim()) return;
    updateConsumer(connection.id, { topics: [...connection.consumer.topics, topicDraft.trim()] });
    setTopicDraft('');
  };
  const handleRemoveTopic = (index: number): void => {
    if (connection) {
      updateConsumer(connection.id, {
        topics: connection.consumer.topics.filter((_, i) => i !== index),
      });
    }
  };
  const offsetSpecInvalid =
    consumeMode === 'from-offset' && !isValidManualOffset(offsetPartition, offsetValue);
  const timestampInvalid =
    consumeMode === 'from-timestamp' && Number.isNaN(new Date(timestampDraft).getTime());

  if (!connection) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
        <p className="text-sp-13 text-sp-muted">This tab has no Kafka connection.</p>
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
  const isLive = connection.status !== 'disconnected';
  if (!isLive) sendShortcut.current = handleConnect;
  const brokers = connection.bootstrapBrokers.join(', ');

  const compose = (
    <Floater radius="panel" className="flex h-full flex-col overflow-hidden">
      <Tabs
        value={activeTab}
        onValueChange={(tab) => setActiveTab(tab === 'consume' ? 'consume' : 'produce')}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList aria-label="Produce or consume" className="mx-3 mt-2 shrink-0 self-start">
          <TabsTrigger value="produce">Produce</TabsTrigger>
          <TabsTrigger value="consume">Consume</TabsTrigger>
        </TabsList>
        <KafkaProducerPanel
          mode={producerMode}
          onModeChange={setProducerMode}
          recordsJson={recordsJson}
          onRecordsJsonChange={setRecordsJson}
          connection={connection}
          updateConnection={updateConnection}
          produceKey={produceKey}
          setProduceKey={setProduceKey}
          produceKeyEncoding={produceKeyEncoding}
          setProduceKeyEncoding={setProduceKeyEncoding}
          produceValue={produceValue}
          setProduceValue={setProduceValue}
          produceValueEncoding={produceValueEncoding}
          setProduceValueEncoding={setProduceValueEncoding}
          produceHeaders={produceHeaders}
          setProduceHeaders={setProduceHeaders}
          producePartition={producePartition}
          setProducePartition={setProducePartition}
          produceSchemaId={produceSchemaId}
          setProduceSchemaId={setProduceSchemaId}
          produceKeySchemaId={produceKeySchemaId}
          setProduceKeySchemaId={setProduceKeySchemaId}
          produceValueSubject={produceValueSubject}
          setProduceValueSubject={setProduceValueSubject}
          produceKeySubject={produceKeySubject}
          setProduceKeySubject={setProduceKeySubject}
          produceError={produceError}
          produceTombstone={produceTombstone}
          setProduceTombstone={setProduceTombstone}
          onProduce={() => void handleProduce()}
          saved={{
            count: templates.length,
            list: (
              <MessageTemplateList<KafkaProduceTemplate>
                templates={templates}
                onChange={(next) => updateConnection(connection.id, { templates: next })}
                onLoad={loadTemplate}
                onSend={(t) => void sendTemplate(t)}
                createFromComposer={createTemplate}
                canSend={isConnected && Boolean(connection.defaultTopic)}
                describe={(t) => (t.tombstone ? '<tombstone>' : t.value)}
              />
            ),
          }}
        />
        <KafkaConsumerPanel
          connection={connection}
          updateConsumer={updateConsumer}
          topicDraft={topicDraft}
          setTopicDraft={setTopicDraft}
          consumeMode={consumeMode}
          onConsumeModeChange={handleConsumeModeChange}
          offsetPartition={offsetPartition}
          setOffsetPartition={setOffsetPartition}
          offsetValue={offsetValue}
          setOffsetValue={setOffsetValue}
          timestampDraft={timestampDraft}
          setTimestampDraft={setTimestampDraft}
          offsetSpecInvalid={offsetSpecInvalid}
          timestampInvalid={timestampInvalid}
          onAddTopic={handleAddTopic}
          onRemoveTopic={handleRemoveTopic}
          onSubscribe={handleSubscribe}
          onUnsubscribe={() => void kafkaManager.unsubscribe(connection.id)}
          onPause={() => void setKafkaConsumerPaused(connection.id, true)}
          onResume={() => void setKafkaConsumerPaused(connection.id, false)}
          consumerPaused={connection.consumer.paused === true}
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
        <div className="sp-target-url flex min-w-0 flex-1 items-center">
          {isLive ? (
            <span className="truncate px-1.5 font-mono text-sp-13 text-sp-text">
              <VariableText text={brokers} />
            </span>
          ) : (
            <button
              type="button"
              onClick={editBrokers}
              aria-label={`Edit brokers: ${brokers || 'none'}`}
              className="h-7 min-w-0 flex-1 truncate rounded-sp-btn px-1.5 text-left font-mono text-sp-13 text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
            >
              {brokers ? (
                <VariableText text={brokers} />
              ) : (
                <span className="font-sans text-sp-muted">Add a broker</span>
              )}
            </button>
          )}
        </div>
        <CountToggle
          label="Options"
          count={kafkaOptionsCount(connection)}
          expanded={optionsOpen}
          onToggle={() => setOptionsOpen(!optionsOpen)}
        />
        <CountToggle
          label="Admin"
          count={0}
          expanded={adminOpen}
          onToggle={() => setAdminOpen(!adminOpen)}
        />
        <KafkaCodeButton
          connection={connection}
          sample={{
            key: produceKey,
            value: produceValue,
            tombstone: produceTombstone,
            headers: produceHeaders,
          }}
        />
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
          state={isConnected ? 'live' : isLive ? 'busy' : 'idle'}
          label="Connect"
          icon={<Plug aria-hidden="true" />}
          shortcut={modLabel('↵')}
          onAction={handleConnect}
          onDisconnect={() => void kafkaConnection.disconnect()}
          busyLabel="Connecting…"
        />
      </Floater>
      <ConnectErrorBanner error={connectError.error} />
      <DeleteDialog />
      <StreamSplit
        config={
          optionsOpen && (
            <KafkaConnectionForm
              connection={connection}
              live={isLive}
              controller={kafkaConnection}
            />
          )
        }
        log={
          // Both stay mounted, so a listed topic or a selected message is still there.
          <>
            <KafkaMessagesPanel
              hidden={adminOpen}
              connection={connection}
              paused={paused}
              onPausedChange={setPaused}
              compose={compose}
            />
            <KafkaAdminPanel key={connection.id} hidden={!adminOpen} connection={connection} />
          </>
        }
      />
    </div>
  );
}

export default withErrorBoundary(KafkaClient);
