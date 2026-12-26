import { jsonLosesPrecision } from '@shared/text/lossless-json';
import { memo, type ReactNode, useState } from 'react';
import {
  DirectionTag,
  LogDetail,
  LogPayload,
  logRowClass,
  PHONE_ONLY,
} from '@/components/shared/messageLog/LogParts';
import type { LogRowProps } from '@/components/shared/messageLog/LogRows';
import {
  MessageAssertionBadge,
  MessageAssertionButton,
  MessageAssertionDetails,
} from '@/components/shared/messageLog/MessageAssertionControls';
import { LogToolbar } from '@/components/shared/messageLog/MessageLogControls';
import { StreamLog, type StreamLogColumn } from '@/components/shared/messageLog/StreamLog';
import { StreamPanes } from '@/components/shared/StreamSplit';
import { Segmented } from '@/components/ui/spatial';
import { mqttToLogEntries } from '@/features/mqtt/lib/mqttLogExport';
import { displayMqttBinary, mqttBinaryLength } from '@/features/mqtt/lib/mqttPayload';
import {
  type MqttConnection,
  type MqttMessage,
  type MqttMessageDirection,
  useMqttStore,
} from '@/features/mqtt/store/useMqttStore';
import { formatClockTime } from '@/lib/shared/console-format';
import { cn } from '@/lib/shared/utils';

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
          The body is the payload. Read <code className="font-mono">topic</code>,{' '}
          <code className="font-mono">qos</code> and <code className="font-mono">retain</code> with{' '}
          <code className="font-mono">pm.response.headers.get()</code>.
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

const MESSAGE_GRID =
  'grid-cols-[72px_88px_minmax(0,1fr)_minmax(0,2fr)] max-sm:grid-cols-[72px_minmax(0,1fr)_minmax(0,2fr)]';
const MESSAGE_COLUMNS: readonly StreamLogColumn[] = [
  { label: 'Direction' },
  { label: 'Time', wideOnly: true },
  { label: 'Topic' },
  { label: 'Payload' },
];

const MESSAGE_FILTERS: ReadonlyArray<{ value: MqttMessageDirection | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'sent', label: 'Sent' },
  { value: 'received', label: 'Received' },
  { value: 'system', label: 'System' },
];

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
        className={cn(logRowClass(selected), MESSAGE_GRID)}
      >
        <DirectionTag direction={message.direction} />
        <span className="text-sp-11 text-sp-dim tabular-nums max-sm:hidden">
          {formatClockTime(message.timestamp)}
        </span>
        <span className="truncate text-sp-12 text-sp-muted">{message.topic}</span>
        <span className="flex min-w-0 items-center text-sp-12">
          {message.retain && (
            <span className="mr-2 shrink-0 font-sans text-sp-muted">Retained</span>
          )}
          <span className={cn('truncate', message.error ? 'text-danger' : 'text-sp-text')}>
            {message.error || displayMqttBinary(message.payload, message.payloadEncoding)}
          </span>
          <MessageAssertionBadge result={message.assertion} />
        </span>
      </button>
    </li>
  );
});

interface MqttMessagesPanelProps {
  connection: MqttConnection;
  messageFilter: MqttMessageDirection | 'all';
  onClearMessages: () => void;
  onMessageFilterChange: (filter: MqttMessageDirection | 'all') => void;
  onSearchQueryChange: (query: string) => void;
  onSelectMessage: (id: string | null) => void;
  /** Updates are paused: the log holds what had arrived by then. */
  frozen: boolean;
  onFrozenChange: (frozen: boolean) => void;
  /** Messages that arrived since the view was paused. */
  newCount: number;
  searchQuery: string;
  selectedMessage: MqttMessage | null;
  /** Live messages under the current filter (ignores pause) — what Export writes. */
  filteredMessages: MqttMessage[];
  visibleMessages: MqttMessage[];
  /** Publish and subscribe, under the log. */
  compose: ReactNode;
}

/** The message log, the selected message beside it and the compose box under it. */
export function MqttMessagesPanel({
  connection,
  messageFilter,
  onClearMessages,
  onMessageFilterChange,
  onSearchQueryChange,
  onSelectMessage,
  frozen,
  onFrozenChange,
  newCount,
  searchQuery,
  selectedMessage,
  filteredMessages,
  visibleMessages,
  compose,
}: MqttMessagesPanelProps) {
  return (
    <StreamPanes
      logShare={50}
      compose={compose}
      detail={
        selectedMessage && (
          <MessageDetail
            key={selectedMessage.id}
            message={selectedMessage}
            onClose={() => onSelectMessage(null)}
          />
        )
      }
      log={
        <StreamLog
          label="MQTT messages"
          noun="message"
          columns={MESSAGE_COLUMNS}
          grid={MESSAGE_GRID}
          items={visibleMessages}
          total={connection.messages.length}
          droppedCount={connection.droppedCount}
          newCount={newCount}
          Row={MessageRow}
          selectedId={selectedMessage?.id ?? null}
          onSelect={onSelectMessage}
          toolbar={
            <LogToolbar
              query={searchQuery}
              onQueryChange={onSearchQueryChange}
              searchPlaceholder="Search topic, payload"
              filter={messageFilter}
              onFilterChange={onMessageFilterChange}
              filterOptions={MESSAGE_FILTERS}
              frozen={frozen}
              newCount={newCount}
              onFrozenChange={onFrozenChange}
              exportEntries={() => mqttToLogEntries(filteredMessages)}
              exportName={`${connection.name}-mqtt`}
              exportMeta={{ protocol: 'mqtt', brokerUrl: connection.brokerUrl }}
              exportDisabled={filteredMessages.length === 0}
              onClear={onClearMessages}
              hasEntries={connection.messages.length > 0}
            >
              <MqttAssertionButton connection={connection} />
            </LogToolbar>
          }
        />
      }
    />
  );
}

/** Everything a message carries besides its topic and payload, in the order it is useful. */
function messageProperties(message: MqttMessage): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (message.topic) rows.push(['QoS', String(message.qos)]);
  if (message.responseTopic) rows.push(['Response topic', message.responseTopic]);
  if (message.correlationData !== undefined) {
    rows.push([
      'Correlation data',
      message.correlationDataEncoding === 'base64'
        ? `${displayMqttBinary(message.correlationData, 'base64')} (hex)`
        : message.correlationData,
    ]);
  }
  if (message.contentType) rows.push(['Content type', message.contentType]);
  if (message.payloadFormatIndicator !== undefined) {
    rows.push(['Payload format', message.payloadFormatIndicator ? 'UTF-8 text' : 'Bytes']);
  }
  if (message.latencyMs !== undefined) rows.push(['Round trip', `${message.latencyMs} ms`]);
  if (message.subscriptionIdentifier !== undefined) {
    const ids = message.subscriptionIdentifier;
    rows.push(['Subscription ID', Array.isArray(ids) ? ids.join(', ') : String(ids)]);
  }
  return rows;
}

function MessageDetail({ message, onClose }: { message: MqttMessage; onClose: () => void }) {
  const [binaryView, setBinaryView] = useState<'hex' | 'base64'>('hex');
  const isBinary = message.payloadEncoding === 'base64';
  const payload = isBinary
    ? displayMqttBinary(message.payload, 'base64', binaryView)
    : formatJson(message.payload);
  const properties = messageProperties(message);
  const userProperties = Object.entries(message.userProperties ?? {}).map(
    ([key, value]): [string, string] => [key, Array.isArray(value) ? value.join(', ') : value]
  );

  return (
    <LogDetail
      label="Selected message"
      onClose={onClose}
      copyText={payload}
      meta={
        <>
          {message.topic && (
            <span className="min-w-0 truncate font-mono text-sp-text" title={message.topic}>
              {message.topic}
            </span>
          )}
          <span className={PHONE_ONLY}>{formatClockTime(message.timestamp)}</span>
          {message.retain && <span>Retained</span>}
        </>
      }
    >
      <MessageAssertionDetails result={message.assertion} />
      {message.error && (
        <p className="text-sp-12 text-danger [overflow-wrap:anywhere]">{message.error}</p>
      )}
      {isBinary && (
        <div className="flex items-center gap-3 text-sp-12 text-sp-muted">
          <Segmented
            size="sm"
            ariaLabel="Show bytes as"
            value={binaryView}
            onChange={setBinaryView}
            options={[
              { value: 'hex', label: 'Hex' },
              { value: 'base64', label: 'Base64' },
            ]}
          />
          <span className="tabular-nums">{mqttBinaryLength(message.payload, 'base64')} bytes</span>
        </div>
      )}
      {/* A failed send or a status row repeats its error as the payload. */}
      {message.payload !== message.error && <LogPayload label="Payload">{payload}</LogPayload>}
      {properties.length > 0 && <PropertyList entries={properties} />}
      {userProperties.length > 0 && (
        <PropertyList title="User properties" entries={userProperties} />
      )}
    </LogDetail>
  );
}

function PropertyList({ title, entries }: { title?: string; entries: Array<[string, string]> }) {
  return (
    <div className="space-y-1">
      {title && <h4 className="sp-label">{title}</h4>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sp-12">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-sp-muted">{key}</dt>
            <dd className="font-mono text-sp-text [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
