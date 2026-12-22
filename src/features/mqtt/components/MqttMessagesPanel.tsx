import { jsonLosesPrecision } from '@shared/text/lossless-json';
import { Search, Trash2 } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { LogLiveSummary } from '@/components/shared/messageLog/LogLiveSummary';
import { type LogRowProps, LogRows } from '@/components/shared/messageLog/LogRows';
import {
  MessageAssertionBadge,
  MessageAssertionButton,
  MessageAssertionDetails,
} from '@/components/shared/messageLog/MessageAssertionControls';
import {
  DroppedNotice,
  JumpToLatestPill,
  LogExportMenu,
} from '@/components/shared/messageLog/MessageLogControls';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { CodeEditorFrame, Floater, Stat } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { mqttToLogEntries } from '@/features/mqtt/lib/mqttLogExport';
import { displayMqttBinary, mqttBinaryLength } from '@/features/mqtt/lib/mqttPayload';
import {
  type MqttConnection,
  type MqttMessage,
  type MqttMessageDirection,
  useMqttStore,
} from '@/features/mqtt/store/useMqttStore';
import { appendedVersion, useStickToBottom } from '@/hooks/useStickToBottom';
import { formatClockTime } from '@/lib/shared/console-format';
import { filteredEmptyText } from '@/lib/shared/messageLog';
import { cn } from '@/lib/shared/utils';
import { MQTT_GREEN, QosPill } from './mqttUi';

const ASSERTION_EXAMPLE = `pm.test('reading is in range', () => {
  pm.expect(pm.response.headers.get('topic')).to.match(/^sensors\\//);
  pm.expect(pm.response.json().value).to.be.within(0, 100);
});`;

/** The message-assertion editor (#936) bound to one connection. */
function MqttAssertionButton({ connection }: { connection: MqttConnection }) {
  return (
    <MessageAssertionButton
      example={ASSERTION_EXAMPLE}
      hint={
        <>
          The body is the payload;{' '}
          <code className="font-mono">pm.response.headers.get('topic')</code> (also{' '}
          <code className="font-mono">qos</code>, <code className="font-mono">retain</code>) reads
          the metadata.
        </>
      }
      config={connection.messageAssertion}
      onChange={(config) =>
        useMqttStore.getState().updateConnection(connection.id, { messageAssertion: config })
      }
    />
  );
}

function formatJson(value: string): string {
  // Re-serialising would round big integers / rewrite `1.0`: show the raw text.
  if (jsonLosesPrecision(value)) return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

/**
 * One row in the message log. Memoized so a high-throughput batch only renders
 * the newly-arrived rows — the MQTT store preserves object identity for existing
 * messages, and MqttClient provides a stable selection callback.
 */
const MessageRow = memo(function MessageRow({
  item: message,
  selected,
  onSelect,
}: LogRowProps<MqttMessage>) {
  const label = message.error
    ? `MQTT message error: ${message.error}`
    : `MQTT message on ${message.topic || 'unknown topic'}`;

  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(message.id)}
        aria-label={label}
        aria-pressed={selected}
        className={cn(
          'grid w-full items-center gap-2 px-3 py-1.5 text-left font-mono border-l-2 transition-colors sp-stream-row',
          selected ? 'bg-sp-active border-l-sp-accent' : 'border-l-transparent hover:bg-sp-hover'
        )}
        style={{ gridTemplateColumns: '40px 50px 110px 1fr auto' }}
      >
        <div>
          <QosPill qos={message.qos} />
        </div>
        <span className="text-sp-dim">
          {message.retain ? <span style={{ color: MQTT_GREEN }}>R</span> : '—'}
        </span>
        <span className="text-sp-dim tabular-nums">{formatClockTime(message.timestamp)}</span>
        <span className="truncate">
          {message.topic && (
            <span style={{ color: MQTT_GREEN }} className="mr-2">
              {message.topic}
            </span>
          )}
          {message.payloadEncoding === 'base64' && !message.error && (
            <span className="mr-2 text-sp-dim">[binary]</span>
          )}
          <span
            className={cn(message.error ? 'text-danger' : 'text-sp-text')}
            title={message.payload}
          >
            {message.error
              ? message.error
              : displayMqttBinary(message.payload, message.payloadEncoding)}
          </span>
        </span>
        <MessageAssertionBadge result={message.assertion} />
      </button>
    </li>
  );
});

interface MqttMessagesPanelProps {
  connection: MqttConnection;
  messageFilter: MqttMessageDirection | 'all';
  msgPerSec: number;
  onClearMessages: () => void;
  onMessageFilterChange: (filter: MqttMessageDirection | 'all') => void;
  onSearchQueryChange: (query: string) => void;
  onSelectMessage: (id: string) => void;
  /** Shared FreezeToggle, owned by MqttClient (it holds the frozen state). */
  freezeControl: ReactNode;
  /** Messages that arrived since the view was frozen. */
  newCount: number;
  rapidStream: boolean;
  searchQuery: string;
  selectedMessage: MqttMessage | null;
  selectedMessageId: string | null;
  /** Live messages under the current filter (ignores pause) — what Export writes. */
  filteredMessages: MqttMessage[];
  visibleMessages: MqttMessage[];
}

/** Message stream controls and detail panel, isolated from connection lifecycle state. */
export function MqttMessagesPanel({
  connection,
  messageFilter,
  msgPerSec,
  onClearMessages,
  onMessageFilterChange,
  onSearchQueryChange,
  onSelectMessage,
  freezeControl,
  newCount,
  rapidStream,
  searchQuery,
  selectedMessage,
  selectedMessageId,
  filteredMessages,
  visibleMessages,
}: MqttMessagesPanelProps) {
  const stick = useStickToBottom<HTMLDivElement>(
    appendedVersion(visibleMessages.length, connection.droppedCount)
  );
  return (
    <TabsContent value="messages" className="flex-1 flex flex-col min-h-0 gap-3 m-0">
      <Floater
        radius="panel"
        className="flex flex-wrap items-center gap-x-8 gap-y-3 px-4 py-3 shrink-0"
      >
        <Stat label="Subscriptions" value={connection.subscriptions.length || '—'} />
        <Stat label="Client ID" value={connection.clientId || '—'} />
        <Stat label="Messages" value={connection.messages.length} />
        <Stat label="Msg/Sec" value={msgPerSec.toFixed(1)} />
        <Stat label="Keepalive" value={`${connection.keepalive}s`} />
      </Floater>

      <div className="flex-1 min-h-0 grid gap-2.5" style={{ gridTemplateColumns: '1.6fr 1fr' }}>
        <Floater radius="panel" className="flex flex-col min-h-0 overflow-hidden">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-sp-line shrink-0">
            <select
              value={messageFilter}
              onChange={(event) =>
                onMessageFilterChange(event.target.value as MqttMessageDirection | 'all')
              }
              aria-label="Filter messages"
              className="h-7 w-28 rounded-sp-btn border border-sp-line bg-sp-surface-lo px-1.5 text-xs text-sp-text outline-none focus-visible:border-sp-accent focus-visible:ring-1 focus-visible:ring-sp-accent"
            >
              <option value="all">All</option>
              <option value="sent">Published</option>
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
                onChange={(event) => onSearchQueryChange(event.target.value)}
                placeholder="Search topic, payload"
                className="h-7 pl-7 text-xs bg-sp-surface-lo border-sp-line font-mono"
              />
            </div>
            {freezeControl}
            <MqttAssertionButton connection={connection} />
            <LogExportMenu
              entries={() => mqttToLogEntries(filteredMessages)}
              name={`${connection.name}-mqtt`}
              meta={{ protocol: 'mqtt', brokerUrl: connection.brokerUrl }}
              disabled={filteredMessages.length === 0}
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={onClearMessages}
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
            style={{ gridTemplateColumns: '40px 50px 110px 1fr' }}
          >
            <span className="sp-label">QoS</span>
            <span className="sp-label">Ret</span>
            <span className="sp-label">Time</span>
            <span className="sp-label">Topic / Payload</span>
          </div>

          <DroppedNotice dropped={connection.droppedCount} />
          <LogLiveSummary
            count={appendedVersion(connection.messages.length, connection.droppedCount)}
            noun="message"
          />
          <div className="relative flex-1 min-h-0">
            <div ref={stick.ref} onScroll={stick.onScroll} className="h-full overflow-auto">
              <div
                role="log"
                aria-live="off"
                aria-label="MQTT messages"
                className="text-xs"
                data-stream-rapid={rapidStream || undefined}
              >
                <LogRows
                  items={visibleMessages}
                  Row={MessageRow}
                  rowHeight={32}
                  selectedId={selectedMessageId}
                  onSelect={onSelectMessage}
                  as="ul"
                />
                {visibleMessages.length === 0 && (
                  <div className="px-3 py-8 text-center text-sp-muted">
                    {connection.messages.length === 0
                      ? 'No messages yet.'
                      : filteredEmptyText('message', newCount)}
                  </div>
                )}
              </div>
            </div>
            <JumpToLatestPill visible={stick.showJump} onClick={stick.jumpToLatest} />
          </div>
        </Floater>

        <MessageDetail message={selectedMessage} />
      </div>
    </TabsContent>
  );
}

function MessageDetail({ message }: { message: MqttMessage | null }) {
  const [binaryView, setBinaryView] = useState<'hex' | 'base64'>('hex');
  if (!message) {
    return (
      <Floater radius="panel" className="flex flex-col min-h-0 overflow-hidden">
        <div className="flex flex-1 items-center justify-center text-sm text-sp-muted">
          Select a message to inspect.
        </div>
      </Floater>
    );
  }

  const metadata: Array<[string, string]> = [];
  if (message.responseTopic) metadata.push(['Response topic', message.responseTopic]);
  if (message.correlationData !== undefined) {
    metadata.push([
      'Correlation data',
      message.correlationDataEncoding === 'base64'
        ? `${displayMqttBinary(message.correlationData, 'base64')} (hex)`
        : message.correlationData,
    ]);
  }
  if (message.contentType) metadata.push(['Content type', message.contentType]);
  if (message.payloadFormatIndicator !== undefined) {
    metadata.push([
      'Payload format',
      message.payloadFormatIndicator ? 'UTF-8 (indicator 1)' : 'bytes (indicator 0)',
    ]);
  }
  if (message.latencyMs !== undefined) metadata.push(['Round trip', `${message.latencyMs} ms`]);
  if (message.subscriptionIdentifier !== undefined) {
    const ids = message.subscriptionIdentifier;
    metadata.push(['Subscription id', Array.isArray(ids) ? ids.join(', ') : String(ids)]);
  }
  const isBinary = message.payloadEncoding === 'base64';
  const formattedPayload = isBinary
    ? displayMqttBinary(message.payload, 'base64', binaryView)
    : formatJson(message.payload);

  return (
    <Floater radius="panel" className="flex flex-col min-h-0 overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-sp-line shrink-0">
        <span className="sp-label">Message</span>
        <QosPill qos={message.qos} />
        {message.retain && (
          <span className="font-mono text-sp-11" style={{ color: MQTT_GREEN }}>
            retained
          </span>
        )}
        <span className="ml-auto font-mono text-sp-11 text-sp-dim">
          {new Date(message.timestamp).toLocaleString()}
        </span>
      </div>

      <ScrollArea className="flex-1 min-h-0">
        <div className="p-3 space-y-3">
          <MessageAssertionDetails result={message.assertion} />
          {message.topic && (
            <div className="space-y-1">
              <div className="sp-label">Topic</div>
              <div className="font-mono text-sp-12" style={{ color: MQTT_GREEN }}>
                {message.topic}
              </div>
            </div>
          )}

          {message.userProperties && Object.keys(message.userProperties).length > 0 && (
            <MetadataGrid
              label="User properties (v5)"
              entries={Object.entries(message.userProperties).map(([key, value]) => [
                key,
                Array.isArray(value) ? value.join(', ') : value,
              ])}
            />
          )}

          {metadata.length > 0 && <MetadataGrid label="MQTT 5 metadata" entries={metadata} />}

          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="sp-label">Payload</span>
              {isBinary && (
                <>
                  <span className="font-mono text-sp-11 text-sp-dim">
                    binary · {mqttBinaryLength(message.payload, 'base64')} bytes
                  </span>
                  <div className="ml-auto flex gap-1">
                    {(['hex', 'base64'] as const).map((view) => (
                      <button
                        key={view}
                        type="button"
                        onClick={() => setBinaryView(view)}
                        className={cn(
                          'px-1.5 rounded-sp-btn font-mono text-sp-11',
                          binaryView === view ? 'bg-sp-active text-sp-text' : 'text-sp-dim'
                        )}
                      >
                        {view}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <CodeEditorFrame lineCount={formattedPayload.split('\n').length}>
              <pre className="whitespace-pre-wrap break-all text-sp-text">{formattedPayload}</pre>
            </CodeEditorFrame>
          </div>

          {message.error && (
            <div className="space-y-1">
              <div className="sp-label">Error</div>
              <div className="font-mono text-sp-12 text-danger break-all">{message.error}</div>
            </div>
          )}
        </div>
      </ScrollArea>
    </Floater>
  );
}

function MetadataGrid({ label, entries }: { label: string; entries: Array<[string, string]> }) {
  return (
    <div className="space-y-1">
      <div className="sp-label">{label}</div>
      <div
        className="grid gap-x-3 gap-y-1 font-mono text-sp-11-5"
        style={{ gridTemplateColumns: 'auto 1fr' }}
      >
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <span className="text-sp-muted">{key}</span>
            <span className="text-sp-text break-all">{value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
