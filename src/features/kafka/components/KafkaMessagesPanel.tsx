import { reformatJsonLossless } from '@shared/text/lossless-json';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { LogDetail, LogPayload, PHONE_ONLY } from '@/components/shared/messageLog/LogParts';
import {
  MessageAssertionButton,
  MessageAssertionDetails,
} from '@/components/shared/messageLog/MessageAssertionControls';
import { LogToolbar, useFrozenView } from '@/components/shared/messageLog/MessageLogControls';
import { StreamLog } from '@/components/shared/messageLog/StreamLog';
import { StreamPanes } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { kafkaToLogEntries } from '@/features/kafka/lib/kafkaLogExport';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { formatClockTime } from '@/lib/shared/console-format';
import { getElectronAPI } from '@/lib/shared/platform';
import type { KafkaConnection, KafkaMessage } from '../store/useKafkaStore';
import { KafkaMessageRow, MESSAGE_COLUMNS, MESSAGE_GRID } from './KafkaMessageRow';
import { schemaLabel } from './shared';

const ASSERTION_EXAMPLE = `pm.test('order has an id', () => {
  pm.expect(pm.response.headers.get('kafka-topic')).to.equal('orders');
  pm.expect(pm.response.json()).to.have.property('orderId');
});`;

const MESSAGE_FILTERS: ReadonlyArray<{
  value: 'all' | 'sent' | 'received' | 'system';
  label: string;
}> = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'received', label: 'Received' },
  { value: 'system', label: 'System' },
];

/** The message-assertion editor (#936) bound to one connection. */
function KafkaAssertionButton({ connection }: { connection: KafkaConnection }) {
  return (
    <MessageAssertionButton
      example={ASSERTION_EXAMPLE}
      hint={
        <>
          The body is the value. <code className="font-mono">pm.response.headers</code> holds the
          record headers and <code className="font-mono">kafka-topic</code>,{' '}
          <code className="font-mono">kafka-partition</code>,{' '}
          <code className="font-mono">kafka-offset</code> and{' '}
          <code className="font-mono">kafka-key</code>.
        </>
      }
      config={connection.messageAssertion}
      onChange={(config) =>
        useKafkaStore.getState().updateConnection(connection.id, { messageAssertion: config })
      }
    />
  );
}

/** Pretty-print JSON values; integers beyond 2^53 keep their exact digits. */
function tryFormatJson(value: string): string {
  try {
    return reformatJsonLossless(value, 2);
  } catch {
    return value;
  }
}

interface KafkaMessagesPanelProps {
  /** Admin has the room: keep the selection, draw nothing. */
  hidden?: boolean;
  connection: KafkaConnection;
  paused: boolean;
  onPausedChange: (paused: boolean) => void;
  /** Produce and consume, under the log. */
  compose: ReactNode;
}

/** The message log, the selected message beside it and the compose box under it. */
export function KafkaMessagesPanel({
  hidden = false,
  connection,
  paused,
  onPausedChange,
  compose,
}: KafkaMessagesPanelProps) {
  const messageFilter = useKafkaStore((state) => state.messageFilter);
  const searchQuery = useKafkaStore((state) => state.searchQuery);
  const clearMessages = useKafkaStore((state) => state.clearMessages);
  const setMessageFilter = useKafkaStore((state) => state.setMessageFilter);
  const setSearchQuery = useKafkaStore((state) => state.setSearchQuery);
  const getFilteredMessages = useKafkaStore((state) => state.getFilteredMessages);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [committedTokens, setCommittedTokens] = useState<Set<string>>(() => new Set());

  const filteredMessages = useMemo(
    () => getFilteredMessages(connection.id),
    [connection.id, connection.messages, getFilteredMessages, messageFilter, searchQuery]
  );
  const selectedMessage = useMemo(
    () => connection.messages.find((message) => message.id === selectedMessageId) ?? null,
    [connection.messages, selectedMessageId]
  );

  useEffect(() => {
    setSelectedMessageId(null);
    setCommittedTokens(new Set());
  }, [connection.id]);
  // Shared freeze: a time cutoff, so search/filter still apply and "N new" shows.
  const { visible: visibleMessages, newCount } = useFrozenView(filteredMessages, paused);

  const commit = async (token: string): Promise<void> => {
    const result = await getElectronAPI()?.kafka.commitMessage({
      connectionId: connection.id,
      commitToken: token,
    });
    if (result?.success) setCommittedTokens((current) => new Set(current).add(token));
  };

  if (hidden) return null;

  return (
    <StreamPanes
      logShare={50}
      compose={compose}
      detail={
        selectedMessage && (
          <MessageDetail
            message={selectedMessage}
            committed={
              selectedMessage.commitToken !== undefined &&
              committedTokens.has(selectedMessage.commitToken)
            }
            onCommit={(token) => void commit(token)}
            onClose={() => setSelectedMessageId(null)}
          />
        )
      }
      log={
        <StreamLog
          label="Kafka messages"
          noun="message"
          columns={MESSAGE_COLUMNS}
          grid={MESSAGE_GRID}
          items={visibleMessages}
          total={connection.messages.length}
          droppedCount={connection.droppedCount}
          newCount={newCount}
          Row={KafkaMessageRow}
          selectedId={selectedMessageId}
          onSelect={setSelectedMessageId}
          toolbar={
            <LogToolbar
              query={searchQuery}
              onQueryChange={setSearchQuery}
              searchPlaceholder="Search topic, key, value"
              filter={messageFilter}
              onFilterChange={setMessageFilter}
              filterOptions={MESSAGE_FILTERS}
              frozen={paused}
              newCount={newCount}
              onFrozenChange={onPausedChange}
              exportEntries={() => kafkaToLogEntries(filteredMessages)}
              exportName={`${connection.name}-kafka`}
              exportMeta={{ protocol: 'kafka', brokers: connection.bootstrapBrokers }}
              exportDisabled={filteredMessages.length === 0}
              onClear={() => clearMessages(connection.id)}
              hasEntries={connection.messages.length > 0}
            >
              <KafkaAssertionButton connection={connection} />
            </LogToolbar>
          }
        />
      }
    />
  );
}

function MessageDetail({
  message,
  committed,
  onCommit,
  onClose,
}: {
  message: KafkaMessage;
  committed: boolean;
  onCommit: (token: string) => void;
  onClose: () => void;
}) {
  const headers = Object.entries(message.headers ?? {});
  const { commitToken } = message;
  const value = tryFormatJson(message.value);
  return (
    <LogDetail
      label="Selected message"
      onClose={onClose}
      copyText={message.tombstone ? undefined : value}
      meta={
        <>
          {message.topic && (
            <span className="min-w-0 truncate font-mono text-sp-text" title={message.topic}>
              {message.topic}
            </span>
          )}
          {message.partition !== undefined && (
            <span className="tabular-nums">Partition {message.partition}</span>
          )}
          {message.offset !== undefined && (
            <span className="tabular-nums">Offset {message.offset}</span>
          )}
          <span className={PHONE_ONLY}>{formatClockTime(message.timestamp)}</span>
          {commitToken && (
            <Button
              size="sm"
              variant="outline"
              disabled={committed}
              onClick={() => onCommit(commitToken)}
            >
              {committed ? 'Offset committed' : 'Commit offset'}
            </Button>
          )}
        </>
      }
    >
      <MessageAssertionDetails result={message.assertion} />
      {message.error && (
        <p className="text-sp-12 text-danger [overflow-wrap:anywhere]">{message.error}</p>
      )}
      {message.key && (
        <PayloadField
          label="Key"
          encoding={message.keyEncoding}
          schema={schemaLabel(message.keySchema)}
        >
          {message.key}
        </PayloadField>
      )}
      {message.tombstone ? (
        <p className="text-sp-12 text-sp-text">
          Null value (tombstone). Consumers may treat it as a delete.
        </p>
      ) : (
        // A failed send or a status row repeats its error as the value.
        message.value !== message.error && (
          <PayloadField
            label="Value"
            encoding={message.valueEncoding}
            schema={schemaLabel(message.valueSchema)}
          >
            {value}
          </PayloadField>
        )
      )}
      {headers.length > 0 && (
        <div className="space-y-1">
          <h4 className="sp-label">Headers</h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sp-12">
            {headers.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="font-mono text-sp-muted">{key}</dt>
                <dd className="font-mono text-sp-text [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {message.binaryHeaders && message.binaryHeaders.length > 0 && (
        <details>
          <summary className="cursor-pointer sp-label">Headers as Base64</summary>
          <LogPayload>{JSON.stringify(message.binaryHeaders, null, 2)}</LogPayload>
        </details>
      )}
    </LogDetail>
  );
}

/** A key or a value, with how it was decoded beside its label. */
function PayloadField({
  label,
  encoding,
  schema,
  children,
}: {
  label: string;
  encoding: KafkaMessage['valueEncoding'];
  schema: string | undefined;
  children: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-4 text-sp-12 text-sp-muted">
        <h4>{label}</h4>
        {encoding === 'base64' && <span>Base64</span>}
        {schema && <span>{schema}</span>}
      </div>
      <LogPayload>{children}</LogPayload>
    </div>
  );
}
