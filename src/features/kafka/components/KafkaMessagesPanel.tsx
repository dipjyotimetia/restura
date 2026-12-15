import { reformatJsonLossless } from '@shared/text/lossless-json';
import { Activity, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import {
  MessageAssertionBadge,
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CodeEditorFrame, Floater, Stat } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { isKafkaBrowse } from '@/features/kafka/lib/kafkaBrowse';
import { kafkaToLogEntries } from '@/features/kafka/lib/kafkaLogExport';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { formatClockTime } from '@/lib/shared/console-format';
import { filteredEmptyText } from '@/lib/shared/messageLog';
import { getElectronAPI } from '@/lib/shared/platform';
import { useRapidAppendFlag } from '@/lib/shared/useRapidAppendFlag';
import { cn } from '@/lib/shared/utils';
import type { KafkaConnection } from '../store/useKafkaStore';
import { KAFKA_PINK, partitionColor, schemaLabel } from './shared';

function PartitionPill({ partition, count }: { partition: number; count?: number }) {
  const color = partitionColor(partition);
  return (
    <span
      className="inline-flex items-center gap-1.5 h-6 px-2 font-mono font-bold text-sp-11 tabular-nums rounded-sp-chip"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      }}
    >
      <span>P{partition}</span>
      {count !== undefined && (
        <span className="font-normal opacity-80">{count.toLocaleString()}</span>
      )}
    </span>
  );
}

function PartitionMiniPill({ partition }: { partition: number }) {
  const color = partitionColor(partition);
  return (
    <span
      className="inline-flex items-center justify-center h-5 w-8 font-mono font-bold text-sp-9 rounded-sp-chip"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 15%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      }}
    >
      P{partition}
    </span>
  );
}

const ASSERTION_EXAMPLE = `pm.test('order has an id', () => {
  pm.expect(pm.response.headers.get('kafka-topic')).to.equal('orders');
  pm.expect(pm.response.json()).to.have.property('orderId');
});`;

/** The record-assertion editor (#936) bound to one connection. */
function KafkaAssertionButton({ connection }: { connection: KafkaConnection }) {
  return (
    <MessageAssertionButton
      noun="record"
      example={ASSERTION_EXAMPLE}
      hint={
        <>
          The body is the value; <code className="font-mono">pm.response.headers</code> holds the
          record headers plus <code className="font-mono">kafka-topic</code>,{' '}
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

/** The receive log and selected-message inspector, scoped to one connection. */
export function KafkaMessagesPanel({
  connection,
  paused,
  onPausedChange,
}: {
  connection: KafkaConnection;
  paused: boolean;
  onPausedChange: (paused: boolean) => void;
}) {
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
  const partitionCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const message of connection.messages) {
      if (message.partition !== undefined) {
        counts.set(message.partition, (counts.get(message.partition) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort(([left], [right]) => left - right)
      .map(([partition, count]) => ({ partition, count }));
  }, [connection.messages]);
  const msgPerSec = useMemo(() => {
    const cutoff = Date.now() - 5_000;
    const recent = connection.messages.filter(
      (message) => message.direction === 'received' && message.timestamp >= cutoff
    );
    return Math.round((recent.length / 5) * 10) / 10;
  }, [connection.messages]);
  const totalLag = useMemo(
    () =>
      (connection.consumer.lag ?? []).reduce(
        (total, topic) =>
          topic.offsets.reduce((subtotal, offset) => subtotal + BigInt(offset), total),
        0n
      ),
    [connection.consumer.lag]
  );
  const selectedMessage = useMemo(
    () => connection.messages.find((message) => message.id === selectedMessageId) ?? null,
    [connection.messages, selectedMessageId]
  );
  const rapidStream = useRapidAppendFlag(connection.messages.length);

  useEffect(() => {
    setSelectedMessageId(null);
    setCommittedTokens(new Set());
  }, [connection.id]);
  // Shared freeze: a time cutoff, so search/filter still apply and "N new" shows.
  const { visible: visibleMessages, newCount } = useFrozenView(filteredMessages, paused);
  const stick = useStickToBottom<HTMLDivElement>(
    appendedVersion(visibleMessages.length, connection.droppedCount)
  );

  return (
    <TabsContent value="messages" className="flex-1 flex flex-col min-h-0 gap-3 m-0">
      <Floater
        radius="panel"
        className="flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3 shrink-0"
      >
        <Stat label="Partitions" value={partitionCounts.length || '—'} />
        <Stat
          label="Consumer ID"
          value={
            isKafkaBrowse(connection.consumer)
              ? 'None (browse)'
              : connection.consumer.groupId || '—'
          }
        />
        <Stat
          label="Lag"
          value={<span>{connection.consumer.lag ? totalLag.toString() : '—'}</span>}
        />
        <Stat label="Offset Reset" value={connection.consumer.mode} />
        <Stat label="Msg/Sec" value={msgPerSec.toFixed(1)} />
        {partitionCounts.length > 0 && (
          <>
            <span className="h-7 w-px bg-sp-line" />
            <div className="flex flex-wrap items-center gap-1.5">
              {partitionCounts.map(({ partition, count }) => (
                <PartitionPill key={partition} partition={partition} count={count} />
              ))}
            </div>
          </>
        )}
      </Floater>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2.5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Floater radius="panel" className="flex flex-col min-h-0 overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-sp-line shrink-0">
            <select
              value={messageFilter}
              onChange={(event) =>
                setMessageFilter(event.target.value as 'sent' | 'received' | 'system' | 'all')
              }
              aria-label="Filter messages"
              className="h-7 w-28 rounded-sp-btn border border-sp-line bg-sp-surface-lo px-1.5 text-xs text-sp-text outline-none focus-visible:border-sp-accent focus-visible:ring-1 focus-visible:ring-sp-accent"
            >
              <option value="all">All</option>
              <option value="sent">Sent</option>
              <option value="received">Received</option>
              <option value="system">System</option>
            </select>
            <div className="relative flex-1">
              <Search
                className="absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-sp-dim"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search messages"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search topic, key, value"
                className="h-7 pl-7 text-xs bg-sp-surface-lo border-sp-line font-mono"
              />
            </div>
            <FreezeToggle frozen={paused} newCount={newCount} onChange={onPausedChange} />
            <KafkaAssertionButton connection={connection} />
            <LogExportMenu
              entries={() => kafkaToLogEntries(filteredMessages)}
              name={`${connection.name}-kafka`}
              meta={{ protocol: 'kafka', brokers: connection.bootstrapBrokers }}
              disabled={filteredMessages.length === 0}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => clearMessages(connection.id)}
              className="h-7 w-7 p-0"
              title="Clear messages"
              aria-label="Clear messages"
              disabled={connection.messages.length === 0}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
          <div
            className="grid items-center gap-2 px-3 py-1.5 border-b border-sp-line shrink-0"
            style={{ gridTemplateColumns: '40px 80px 110px 130px 1fr' }}
          >
            <span className="sp-label">Part</span>
            <span className="sp-label">Offset</span>
            <span className="sp-label">Time</span>
            <span className="sp-label">Key</span>
            <span className="sp-label">Value</span>
          </div>
          <DroppedNotice dropped={connection.droppedCount} />
          <LogLiveSummary
            count={appendedVersion(connection.messages.length, connection.droppedCount)}
            noun="message"
          />
          <div className="relative flex-1 min-h-0">
            <div ref={stick.ref} onScroll={stick.onScroll} className="h-full overflow-auto">
              <ul
                role="log"
                aria-live="off"
                aria-label="Kafka messages"
                className="text-xs"
                data-stream-rapid={rapidStream || undefined}
              >
                {visibleMessages.map((message) => {
                  const selected = message.id === selectedMessageId;
                  if (message.direction === 'system') {
                    return (
                      <li key={message.id}>
                        <button
                          type="button"
                          aria-label={`Activity: ${message.value}`}
                          aria-pressed={selected}
                          onClick={() => setSelectedMessageId(message.id)}
                          className={cn(
                            'flex w-full items-center gap-2 border-l-2 px-3 py-2 text-left font-mono transition-colors sp-stream-row',
                            selected
                              ? 'bg-sp-active border-l-sp-accent'
                              : 'border-l-transparent hover:bg-sp-hover'
                          )}
                        >
                          <Activity
                            className="h-3.5 w-3.5 shrink-0 text-sp-muted"
                            aria-hidden="true"
                          />
                          <Badge variant="outline" className="shrink-0 text-sp-9">
                            Activity
                          </Badge>
                          <span className="truncate text-sp-text">{message.value}</span>
                          <time className="ml-auto shrink-0 text-sp-dim tabular-nums">
                            {formatClockTime(message.timestamp)}
                          </time>
                        </button>
                      </li>
                    );
                  }
                  return (
                    <li key={message.id}>
                      <button
                        type="button"
                        aria-label={`Kafka record in ${message.topic}, partition ${
                          message.partition ?? 'unknown'
                        }, offset ${message.offset ?? 'unknown'}`}
                        aria-pressed={selected}
                        onClick={() => setSelectedMessageId(message.id)}
                        className={cn(
                          'grid w-full items-center gap-2 px-3 py-1.5 text-left font-mono border-l-2 transition-colors sp-stream-row',
                          selected
                            ? 'bg-sp-active border-l-sp-accent'
                            : 'border-l-transparent hover:bg-sp-hover'
                        )}
                        style={{ gridTemplateColumns: '40px 80px 110px 130px 1fr auto' }}
                      >
                        <div>
                          {message.partition !== undefined ? (
                            <PartitionMiniPill partition={message.partition} />
                          ) : (
                            <span className="text-sp-dim">—</span>
                          )}
                        </div>
                        <span className="text-sp-muted tabular-nums truncate">
                          {message.offset ?? '—'}
                        </span>
                        <span className="text-sp-dim tabular-nums">
                          {formatClockTime(message.timestamp)}
                        </span>
                        <span className="text-sp-muted truncate" title={message.key ?? ''}>
                          {message.key ?? <span className="text-sp-dim">—</span>}
                        </span>
                        <span
                          className={cn('truncate', message.error ? 'text-danger' : 'text-sp-text')}
                          title={message.tombstone ? '<tombstone>' : message.value}
                        >
                          {message.error
                            ? message.error
                            : message.tombstone
                              ? '<tombstone>'
                              : message.value}
                        </span>
                        <MessageAssertionBadge result={message.assertion} />
                      </button>
                    </li>
                  );
                })}
                {visibleMessages.length === 0 && (
                  <li className="px-3 py-8 text-center text-sp-muted">
                    {connection.messages.length === 0
                      ? 'No messages yet.'
                      : filteredEmptyText('message', newCount)}
                  </li>
                )}
              </ul>
            </div>
            <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
          </div>
        </Floater>
        <Floater radius="panel" className="flex flex-col min-h-0 overflow-hidden">
          {selectedMessage ? (
            <>
              <div className="flex items-center gap-2 px-3 py-2 border-b border-sp-line shrink-0">
                <span className="sp-label">Message</span>
                <span className="text-sp-dim font-mono">·</span>
                {selectedMessage.partition !== undefined && (
                  <PartitionMiniPill partition={selectedMessage.partition} />
                )}
                <span className="font-mono text-sp-12 text-sp-muted tabular-nums">
                  {selectedMessage.offset ?? '—'}
                </span>
                <span className="ml-auto font-mono text-sp-11 text-sp-dim">
                  {new Date(selectedMessage.timestamp).toLocaleString()}
                </span>
              </div>
              <ScrollArea className="flex-1 min-h-0">
                <div className="p-3 space-y-3">
                  <MessageAssertionDetails result={selectedMessage.assertion} />
                  {selectedMessage.topic && (
                    <div className="space-y-1">
                      <div className="sp-label">Topic</div>
                      <div className="font-mono text-sp-12" style={{ color: KAFKA_PINK }}>
                        {selectedMessage.topic}
                      </div>
                    </div>
                  )}
                  {selectedMessage.key && (
                    <div className="space-y-1">
                      <div className="sp-label">
                        Key{selectedMessage.keyEncoding === 'base64' ? ' · Base64' : ''}
                        {schemaLabel(selectedMessage.keySchema)}
                      </div>
                      <div className="font-mono text-sp-12 text-sp-text break-all">
                        {selectedMessage.key}
                      </div>
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="sp-label">Headers</div>
                    {selectedMessage.headers && Object.keys(selectedMessage.headers).length > 0 ? (
                      <div
                        className="grid gap-x-3 gap-y-1 font-mono text-sp-11-5"
                        style={{ gridTemplateColumns: 'auto 1fr' }}
                      >
                        {Object.entries(selectedMessage.headers).map(([key, value]) => (
                          <div key={key} className="contents">
                            <span className="text-sp-muted">{key}</span>
                            <span className="text-sp-text break-all">{value}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-sp-dim text-sp-11-5 italic">No headers</div>
                    )}
                  </div>
                  {selectedMessage.binaryHeaders && selectedMessage.binaryHeaders.length > 0 && (
                    <details className="text-sp-11">
                      <summary className="cursor-pointer sp-label">Raw headers · Base64</summary>
                      <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-sp-muted">
                        {JSON.stringify(selectedMessage.binaryHeaders, null, 2)}
                      </pre>
                    </details>
                  )}
                  {selectedMessage.commitToken && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={committedTokens.has(selectedMessage.commitToken)}
                      onClick={() => {
                        const token = selectedMessage.commitToken;
                        if (!token) return;
                        void getElectronAPI()
                          ?.kafka.commitMessage({ connectionId: connection.id, commitToken: token })
                          .then((result) => {
                            if (result.success) {
                              setCommittedTokens((current) => new Set(current).add(token));
                            }
                          });
                      }}
                    >
                      {committedTokens.has(selectedMessage.commitToken)
                        ? 'Offset committed'
                        : 'Commit this message'}
                    </Button>
                  )}
                  {selectedMessage.tombstone && (
                    <div className="space-y-1">
                      <Badge variant="outline">Tombstone</Badge>
                      <p className="text-sp-11 text-sp-muted">
                        Kafka null value. Consumers may interpret this as a delete marker.
                      </p>
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="sp-label">
                      Value
                      {selectedMessage.tombstone
                        ? ' · Tombstone'
                        : selectedMessage.valueEncoding === 'base64'
                          ? ' · Base64'
                          : ''}
                      {schemaLabel(selectedMessage.valueSchema)}
                    </div>
                    {(() => {
                      const formatted = selectedMessage.tombstone
                        ? '<tombstone>'
                        : tryFormatJson(selectedMessage.value);
                      return (
                        <CodeEditorFrame lineCount={formatted.split('\n').length}>
                          <pre className="whitespace-pre-wrap break-all text-sp-text">
                            {formatted}
                          </pre>
                        </CodeEditorFrame>
                      );
                    })()}
                  </div>
                  {selectedMessage.error && (
                    <div className="space-y-1">
                      <div className="sp-label">Error</div>
                      <div className="font-mono text-sp-12 text-danger break-all">
                        {selectedMessage.error}
                      </div>
                    </div>
                  )}
                </div>
              </ScrollArea>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-sp-muted">
              Select a message to inspect.
            </div>
          )}
        </Floater>
      </div>
    </TabsContent>
  );
}
