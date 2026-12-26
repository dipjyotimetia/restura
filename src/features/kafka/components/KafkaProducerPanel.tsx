import { type Dispatch, type ReactNode, type SetStateAction, useId, useState } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { KeyValueTable } from '@/components/shared/KeyValueTable';
import { ComposeFooter } from '@/components/shared/messageLog/ComposeBox';
import { OPTION_GRID, OptionField, OptionToggle } from '@/components/shared/StreamSplit';
import { CountToggle, Segmented } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { KafkaSubjectSelection } from '@/features/kafka/lib/kafkaManager';
import type {
  KafkaAcks,
  KafkaCompression,
  KafkaConnection,
  KafkaPayloadEncoding,
} from '@/features/kafka/store/useKafkaStore';
import { FieldWarning } from '@/features/settings/components/SettingsSectionPrimitives';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import type { KeyValue } from '@/types';
import { KafkaRecordsProducer, type RecordsMode } from './KafkaRecordsProducer';
import { OptionSelect } from './OptionSelect';
import { SchemaRegistryFieldPicker } from './SchemaRegistryPicker';
import { LabeledInput } from './shared';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-[160px]" />
);

export type ProducePayloadMode = KafkaPayloadEncoding | 'json';
export type ProducerMode = 'single' | RecordsMode;

const PRODUCER_MODES: ReadonlyArray<{ value: ProducerMode; label: string }> = [
  { value: 'single', label: 'Single record' },
  { value: 'batch', label: 'Batch' },
  { value: 'stream', label: 'Stream' },
  { value: 'transaction', label: 'Transaction' },
];

const PAYLOAD_MODES: ReadonlyArray<{ value: ProducePayloadMode; label: string }> = [
  { value: 'utf8', label: 'UTF-8 text' },
  { value: 'json', label: 'JSON' },
  { value: 'base64', label: 'Base64 bytes' },
];

const COMPRESSION: KafkaCompression[] = ['none', 'gzip', 'snappy', 'lz4', 'zstd'];

interface KafkaProducerPanelProps {
  mode: ProducerMode;
  onModeChange: (mode: ProducerMode) => void;
  /** The JSON array of the batch, stream and transaction modes. */
  recordsJson: string;
  onRecordsJsonChange: (value: string) => void;
  connection: KafkaConnection;
  updateConnection: (id: string, patch: Partial<KafkaConnection>) => void;
  produceKey: string;
  setProduceKey: Dispatch<SetStateAction<string>>;
  produceKeyEncoding: ProducePayloadMode;
  setProduceKeyEncoding: Dispatch<SetStateAction<ProducePayloadMode>>;
  produceValue: string;
  setProduceValue: Dispatch<SetStateAction<string>>;
  produceValueEncoding: ProducePayloadMode;
  setProduceValueEncoding: Dispatch<SetStateAction<ProducePayloadMode>>;
  produceHeaders: KeyValue[];
  setProduceHeaders: Dispatch<SetStateAction<KeyValue[]>>;
  producePartition: string;
  setProducePartition: Dispatch<SetStateAction<string>>;
  produceSchemaId: string;
  setProduceSchemaId: Dispatch<SetStateAction<string>>;
  produceKeySchemaId: string;
  setProduceKeySchemaId: Dispatch<SetStateAction<string>>;
  produceValueSubject: KafkaSubjectSelection | null;
  setProduceValueSubject: (value: KafkaSubjectSelection | null) => void;
  produceKeySubject: KafkaSubjectSelection | null;
  setProduceKeySubject: (value: KafkaSubjectSelection | null) => void;
  produceError: string | null;
  produceTombstone: boolean;
  setProduceTombstone: Dispatch<SetStateAction<boolean>>;
  onProduce: () => void;
  /** The saved messages, shown above the editor when opened. */
  saved?: { count: number; list: ReactNode };
}

/** Producer controls kept separate from the connection/message controller. */
export function KafkaProducerPanel(props: KafkaProducerPanelProps) {
  const { mode, connection, updateConnection } = props;
  const modePicker = (
    <Segmented
      ariaLabel="Produce mode"
      size="sm"
      className="shrink-0 self-start"
      options={PRODUCER_MODES}
      value={mode}
      onChange={props.onModeChange}
    />
  );
  const settings = <ProducerSettings connection={connection} updateConnection={updateConnection} />;

  return (
    <TabsContent value="produce" className="m-0 flex min-h-0 flex-1 flex-col">
      {mode === 'single' ? (
        <SingleRecord {...props} modePicker={modePicker} settings={settings} />
      ) : (
        <KafkaRecordsProducer
          mode={mode}
          recordsJson={props.recordsJson}
          onRecordsJsonChange={props.onRecordsJsonChange}
          connection={connection}
          updateConnection={updateConnection}
          modePicker={modePicker}
          settings={settings}
        />
      )}
    </TabsContent>
  );
}

function payloadPlaceholder(mode: ProducePayloadMode): string | undefined {
  if (mode === 'base64') return '3q2+7w==';
  if (mode === 'json') return '{"id": 1}';
  return undefined;
}

function SingleRecord({
  connection,
  produceKey,
  setProduceKey,
  produceKeyEncoding,
  setProduceKeyEncoding,
  produceValue,
  setProduceValue,
  produceValueEncoding,
  setProduceValueEncoding,
  produceHeaders,
  setProduceHeaders,
  producePartition,
  setProducePartition,
  produceSchemaId,
  setProduceSchemaId,
  produceKeySchemaId,
  setProduceKeySchemaId,
  produceValueSubject,
  setProduceValueSubject,
  produceKeySubject,
  setProduceKeySubject,
  produceError,
  produceTombstone,
  setProduceTombstone,
  onProduce,
  saved,
  updateConnection,
  modePicker,
  settings,
}: KafkaProducerPanelProps & { modePicker: ReactNode; settings: ReactNode }) {
  const [savedOpen, setSavedOpen] = useState(false);
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const isConnected = connection.status === 'connected';
  const canProduce = isConnected && Boolean(connection.defaultTopic);
  const headerCount = produceHeaders.filter((header) => header.enabled && header.key).length;

  return (
    <>
      {savedOpen && saved?.list}
      <div
        className="min-h-0 flex-1 space-y-3 overflow-auto p-3"
        // Captured, so the JSON editor cannot take the shortcut for itself.
        onKeyDownCapture={(event) => {
          // Ctrl/Cmd+Enter produces, matching the WebSocket / Socket.IO composers.
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.stopPropagation();
            if (canProduce) onProduce();
          }
        }}
      >
        {modePicker}
        <div className={OPTION_GRID}>
          <LabeledInput
            label="Topic"
            value={connection.defaultTopic}
            onValueChange={(defaultTopic) => updateConnection(connection.id, { defaultTopic })}
            placeholder="my-topic"
          />
          <LabeledInput
            label="Key"
            aria-label="Kafka message key"
            value={produceKey}
            onValueChange={setProduceKey}
            placeholder={payloadPlaceholder(produceKeyEncoding)}
          />
          <OptionField label="Key format" htmlFor={fid('key-format')}>
            <OptionSelect<ProducePayloadMode>
              id={fid('key-format')}
              value={produceKeyEncoding}
              onValueChange={setProduceKeyEncoding}
              options={PAYLOAD_MODES}
            />
          </OptionField>
          <LabeledInput
            label="Partition"
            aria-label="Kafka partition"
            value={producePartition}
            onValueChange={setProducePartition}
            inputMode="numeric"
            placeholder="Automatic"
          />
          <OptionField
            label="Value format"
            htmlFor={fid('value-format')}
            help={
              produceValueEncoding === 'base64'
                ? 'Standard Base64 with padding. The decoded bytes are sent.'
                : undefined
            }
          >
            <OptionSelect<ProducePayloadMode>
              id={fid('value-format')}
              value={produceValueEncoding}
              onValueChange={setProduceValueEncoding}
              options={PAYLOAD_MODES}
            />
          </OptionField>
        </div>
        <OptionField label="Value" htmlFor={fid('value')}>
          {produceValueEncoding === 'json' && !produceTombstone ? (
            <CodeEditor
              ariaLabel="Kafka message value"
              value={produceValue}
              onChange={setProduceValue}
              language="json"
              height="160px"
              showCopyButton={false}
              formatOnMount={false}
            />
          ) : (
            <Textarea
              id={fid('value')}
              aria-label="Kafka message value"
              value={produceValue}
              onChange={(event) => setProduceValue(event.target.value)}
              disabled={produceTombstone}
              placeholder={payloadPlaceholder(produceValueEncoding)}
              className="font-mono text-xs"
              rows={5}
            />
          )}
        </OptionField>
        <div>
          <OptionToggle
            label="Send a null value (tombstone)"
            checked={produceTombstone}
            onChange={setProduceTombstone}
          />
          {produceTombstone && (
            <FieldWarning>Compacted topics commonly treat a null value as a delete.</FieldWarning>
          )}
        </div>
        {connection.registry && (
          <>
            <SchemaRegistryFieldPicker
              key={`${connection.id}-value`}
              field="value"
              connectionId={connection.id}
              connected={isConnected}
              topic={connection.defaultTopic}
              schemaId={produceSchemaId}
              onSchemaIdChange={setProduceSchemaId}
              subject={produceValueSubject}
              onSubjectChange={setProduceValueSubject}
              onGenerateExample={(json) => {
                setProduceValue(json);
                setProduceValueEncoding('json');
              }}
            />
            <SchemaRegistryFieldPicker
              key={`${connection.id}-key`}
              field="key"
              connectionId={connection.id}
              connected={isConnected}
              topic={connection.defaultTopic}
              schemaId={produceKeySchemaId}
              onSchemaIdChange={setProduceKeySchemaId}
              subject={produceKeySubject}
              onSubjectChange={setProduceKeySubject}
              onGenerateExample={(json) => {
                // The key editor is single-line; keep the example compact.
                setProduceKey(JSON.stringify(JSON.parse(json)));
                setProduceKeyEncoding('json');
              }}
            />
          </>
        )}
        <details>
          <summary className="cursor-pointer sp-label">
            Headers{headerCount > 0 && ` (${headerCount})`}
          </summary>
          <div className="pt-2">
            {/* Record headers are produced as typed: no {{var}} resolution. */}
            <KeyValueTable
              key={connection.id}
              items={produceHeaders}
              onChange={setProduceHeaders}
              itemLabel="Kafka header"
              addLabel="Add header"
            />
          </div>
        </details>
        {settings}
      </div>
      <ComposeFooter
        live={isConnected}
        action="Produce"
        onAction={onProduce}
        disabled={!canProduce}
        options={
          <>
            {saved && (
              <CountToggle
                label="Saved"
                count={saved.count}
                expanded={savedOpen}
                onToggle={() => setSavedOpen(!savedOpen)}
              />
            )}
            {produceError && (
              <p role="alert" className="min-w-0 text-sp-12 text-danger">
                {produceError}
              </p>
            )}
          </>
        }
      />
    </>
  );
}

/** Settings of every produce mode, folded away: the defaults suit most records. */
function ProducerSettings({
  connection,
  updateConnection,
}: Pick<KafkaProducerPanelProps, 'connection' | 'updateConnection'>) {
  const uid = useId();
  return (
    <details>
      <summary className="cursor-pointer sp-label">Producer settings</summary>
      <div className="space-y-2 pt-2">
        <div className={OPTION_GRID}>
          <OptionField
            label="Acks"
            htmlFor={`${uid}-acks`}
            help={connection.idempotent ? 'The idempotent producer needs -1.' : undefined}
          >
            <OptionSelect
              id={`${uid}-acks`}
              value={connection.idempotent ? '-1' : String(connection.acks)}
              onValueChange={(value) =>
                updateConnection(connection.id, { acks: Number(value) as KafkaAcks })
              }
              disabled={connection.idempotent}
              options={[
                { value: '0', label: '0 (none)' },
                { value: '1', label: '1 (leader)' },
                { value: '-1', label: '-1 (all in-sync replicas)' },
              ]}
            />
          </OptionField>
          <OptionField label="Compression" htmlFor={`${uid}-compression`}>
            <OptionSelect<KafkaCompression>
              id={`${uid}-compression`}
              value={connection.compression}
              onValueChange={(compression) => updateConnection(connection.id, { compression })}
              options={COMPRESSION.map((value) => ({ value, label: value }))}
            />
          </OptionField>
        </div>
        <OptionToggle
          label="Idempotent producer"
          help="Retries never write a record twice to its partition."
          checked={connection.idempotent}
          onChange={(idempotent) => updateConnection(connection.id, { idempotent })}
        >
          {connection.status === 'connected' && (
            <span className="text-sp-muted">Applies the next time you connect.</span>
          )}
        </OptionToggle>
      </div>
    </details>
  );
}
