import { type ReactNode, useId } from 'react';
import { CodeEditorSkeleton } from '@/components/shared/CodeEditorSkeleton';
import { ComposeFooter } from '@/components/shared/messageLog/ComposeBox';
import { OptionSection } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/ui/spatial';
import type { KafkaConnection } from '@/features/kafka/store/useKafkaStore';
import { lazyComponent } from '@/lib/shared/lazyComponent';
import type { KafkaRecordIpc } from '../../../../electron/types/electron-api';
import { useProducerSession } from '../hooks/useProducerSession';
import { LabeledInput } from './shared';

const CodeEditor = lazyComponent(
  () => import('@/components/shared/CodeEditor'),
  <CodeEditorSkeleton className="h-[160px]" />
);

export type RecordsMode = 'batch' | 'stream' | 'transaction';

interface KafkaRecordsProducerProps {
  mode: RecordsMode;
  connection: KafkaConnection;
  updateConnection: (id: string, patch: Partial<KafkaConnection>) => void;
  recordsJson: string;
  onRecordsJsonChange: (value: string) => void;
  modePicker: ReactNode;
  settings: ReactNode;
}

/** Produces a JSON array of records: at once, into a stream or in a transaction. */
export function KafkaRecordsProducer({
  mode,
  connection,
  updateConnection,
  recordsJson,
  onRecordsJsonChange,
  modePicker,
  settings,
}: KafkaRecordsProducerProps) {
  const transactionalId = useId();
  const { busy, message, streamOpen, transactionActive, available, run, update } =
    useProducerSession(connection.id);
  const isConnected = connection.status === 'connected';
  const unavailable = !available || !isConnected || busy;

  const parseRecords = (): KafkaRecordIpc[] => {
    const parsed = JSON.parse(recordsJson) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Records must be a JSON array.');
    return parsed as KafkaRecordIpc[];
  };
  const produceBatch = () =>
    run((kafka) =>
      kafka.produceBatch({
        connectionId: connection.id,
        records: parseRecords(),
        acks: connection.acks,
        compression: connection.compression,
      })
    );
  const openStream = async () => {
    const opened = await run((kafka) =>
      kafka.openProducerStream({
        connectionId: connection.id,
        acks: connection.acks,
        compression: connection.compression,
        batchSize: 100,
        batchTime: 250,
      })
    );
    if (opened) update({ streamOpen: true });
  };
  const closeStream = async () => {
    // Main drops the stream on close even when its final flush fails.
    await run((kafka) => kafka.closeProducerStream({ connectionId: connection.id }));
    update({ streamOpen: false });
  };
  const writeStream = () =>
    run(async (kafka) => {
      const records = parseRecords();
      let buffered = 0;
      for (const record of records) {
        const result = await kafka.writeProducerStream({ connectionId: connection.id, record });
        if (!result.success) return result;
        // accepted=false: queued past the stream's high-water mark, not yet sent.
        if (result.accepted === false) buffered += 1;
      }
      const total = `${records.length} record${records.length === 1 ? '' : 's'}`;
      return {
        success: true,
        message:
          buffered > 0
            ? `${buffered} of ${total} are queued. They are sent as the stream drains.`
            : `${total} written to the stream.`,
      };
    });
  const beginTransaction = async () => {
    if (await run((kafka) => kafka.beginTransaction({ connectionId: connection.id }))) {
      update({ transactionActive: true });
    }
  };
  const endTransaction = async (action: 'commit' | 'abort') => {
    if (await run((kafka) => kafka.endTransaction({ connectionId: connection.id, action }))) {
      update({ transactionActive: false });
    }
  };

  /** The main action, and the ways to end what it started. */
  const { action, onAction, disabled, secondary } = {
    batch: {
      action: 'Produce batch',
      onAction: produceBatch,
      disabled: unavailable,
      secondary: null,
    },
    stream: streamOpen
      ? {
          action: 'Write to stream',
          onAction: writeStream,
          disabled: unavailable,
          secondary: (
            <Button
              size="sm"
              variant="outline"
              disabled={unavailable}
              onClick={() => void closeStream()}
            >
              Close stream
            </Button>
          ),
        }
      : {
          action: 'Open stream',
          onAction: openStream,
          disabled: unavailable || transactionActive,
          secondary: null,
        },
    transaction: transactionActive
      ? {
          action: 'Add batch to transaction',
          onAction: produceBatch,
          disabled: unavailable,
          secondary: (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => void endTransaction('abort')}
              >
                Abort transaction
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => void endTransaction('commit')}
              >
                Commit transaction
              </Button>
            </>
          ),
        }
      : {
          action: 'Begin transaction',
          onAction: beginTransaction,
          disabled: unavailable || !connection.transactionalId || streamOpen,
          secondary: null,
        },
  }[mode];
  /** A disabled button that the rest of the panel does not explain. */
  const blockedBy =
    mode === 'stream' && transactionActive
      ? 'Commit or abort the open transaction first.'
      : mode === 'transaction' && streamOpen
        ? 'Close the open stream first.'
        : null;

  return (
    <>
      <div
        className="min-h-0 flex-1 space-y-3 overflow-auto p-3"
        // Captured, so the JSON editor cannot take the shortcut for itself.
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) void onAction();
          }
        }}
      >
        {modePicker}
        {mode === 'transaction' && (
          <div className="flex flex-wrap items-end gap-3">
            <LabeledInput
              id={transactionalId}
              fieldClassName="flex-1 basis-52"
              label="Transactional ID"
              help="Keep the same ID every time. The broker uses it to finish or cancel this producer's earlier transactions."
              value={connection.transactionalId ?? ''}
              onValueChange={(value) =>
                updateConnection(connection.id, {
                  transactionalId: value || undefined,
                  idempotent: Boolean(value) || connection.idempotent,
                })
              }
            />
            {isConnected && !transactionActive && (
              <p className="flex h-8 items-center text-sp-12 text-sp-muted">
                A new ID applies the next time you connect.
              </p>
            )}
          </div>
        )}
        <OptionSection
          title="Records"
          aside={
            <HelpTip label="Records">
              A JSON array. Each record has a topic and a value, and can have a key, headers and a
              partition: <code className="font-mono">{RECORD_EXAMPLE}</code>
            </HelpTip>
          }
        >
          <CodeEditor
            ariaLabel="Kafka records"
            value={recordsJson}
            onChange={onRecordsJsonChange}
            language="json"
            height="160px"
            showCopyButton={false}
            formatOnMount={false}
          />
        </OptionSection>
        {settings}
      </div>
      <ComposeFooter
        live={isConnected}
        action={action}
        onAction={() => void onAction()}
        disabled={disabled}
        secondary={secondary}
        options={
          <p role="status" className="min-w-0 text-sp-12 text-sp-muted">
            {blockedBy ?? message}
          </p>
        }
      />
    </>
  );
}

const RECORD_EXAMPLE = '{"topic": "orders", "value": {"encoding": "utf8", "data": "hello"}}';
