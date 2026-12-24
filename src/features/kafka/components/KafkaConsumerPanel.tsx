import { Trash2 } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Floater, Segmented } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { isKafkaBrowse } from '@/features/kafka/lib/kafkaBrowse';
import {
  KAFKA_DEFAULT_BROWSE_LAST_N,
  type KafkaConnection,
  type KafkaConsumerMembership,
  type KafkaConsumerState,
} from '@/features/kafka/store/useKafkaStore';
import { isKeyPress } from '@/lib/shared/ime';
import { KafkaPartitionControls } from './KafkaPartitionControls';
import { OptionSelect } from './OptionSelect';
import { KAFKA_PINK } from './shared';

export type ConsumeMode =
  'committed' | 'latest' | 'earliest' | 'from-offset' | 'from-timestamp' | 'last-n';

export const CONSUME_MODE_OPTIONS = [
  { value: 'committed' as const, label: 'Committed offset' },
  { value: 'latest' as const, label: 'Latest messages' },
  { value: 'earliest' as const, label: 'Earliest messages' },
  { value: 'last-n' as const, label: 'Last N per partition' },
  { value: 'from-offset' as const, label: 'Specific offset' },
  { value: 'from-timestamp' as const, label: 'Timestamp' },
];

const MEMBERSHIP_OPTIONS = [
  { value: 'browse' as const, label: 'Browse' },
  { value: 'group' as const, label: 'Consumer group' },
];

/** Start positions that only exist for one membership. */
const GROUP_ONLY_START: ConsumeMode = 'committed';
const BROWSE_ONLY_START: ConsumeMode = 'last-n';

/** Group-only tuning hidden in browse mode (it never joins a group or commits). */
const GROUP_ONLY_NUMERIC_FIELDS = new Set<string>([
  'sessionTimeoutMs',
  'rebalanceTimeoutMs',
  'heartbeatIntervalMs',
  'autoCommitIntervalMs',
]);

const positiveIntOrUndefined = (raw: string): number | undefined => {
  const value = Number(raw);
  return raw.trim() && Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

const consumerNumericFields = [
  ['sessionTimeoutMs', 'Session timeout (ms)'],
  ['rebalanceTimeoutMs', 'Rebalance timeout (ms)'],
  ['heartbeatIntervalMs', 'Heartbeat interval (ms)'],
  ['autoCommitIntervalMs', 'Auto-commit interval (ms)'],
  ['minBytes', 'Minimum fetch (bytes)'],
  ['maxBytes', 'Maximum fetch (bytes)'],
  ['maxBytesPerPartition', 'Maximum per partition (bytes)'],
  ['maxWaitTimeMs', 'Maximum wait (ms)'],
  ['highWaterMark', 'Stream high-water mark (messages)'],
] as const;

interface KafkaConsumerPanelProps {
  connection: KafkaConnection;
  updateConsumer: (id: string, patch: Partial<KafkaConsumerState>) => void;
  topicDraft: string;
  setTopicDraft: Dispatch<SetStateAction<string>>;
  consumeMode: ConsumeMode;
  onConsumeModeChange: (mode: ConsumeMode) => void;
  offsetPartition: string;
  setOffsetPartition: Dispatch<SetStateAction<string>>;
  offsetValue: string;
  setOffsetValue: Dispatch<SetStateAction<string>>;
  timestampDraft: string;
  setTimestampDraft: Dispatch<SetStateAction<string>>;
  offsetSpecInvalid: boolean;
  timestampInvalid: boolean;
  onAddTopic: () => void;
  onRemoveTopic: (index: number) => void;
  onSubscribe: () => void;
  onUnsubscribe: () => void;
  onPause: () => void;
  onResume: () => void;
  consumerPaused: boolean;
}

/** Subscription configuration and controls kept separate from the shell. */
export function KafkaConsumerPanel({
  connection,
  updateConsumer,
  topicDraft,
  setTopicDraft,
  consumeMode,
  onConsumeModeChange,
  offsetPartition,
  setOffsetPartition,
  offsetValue,
  setOffsetValue,
  timestampDraft,
  setTimestampDraft,
  offsetSpecInvalid,
  timestampInvalid,
  onAddTopic,
  onRemoveTopic,
  onSubscribe,
  onUnsubscribe,
  onPause,
  onResume,
  consumerPaused,
}: KafkaConsumerPanelProps) {
  const browse = isKafkaBrowse(connection.consumer);
  const subscribed = connection.consumer.status === 'subscribed';
  const startOptions = CONSUME_MODE_OPTIONS.filter(
    (option) => option.value !== (browse ? GROUP_ONLY_START : BROWSE_ONLY_START)
  );
  const handleMembershipChange = (membership: KafkaConsumerMembership): void => {
    updateConsumer(connection.id, { membership });
    if (membership === 'browse' && consumeMode === GROUP_ONLY_START) {
      onConsumeModeChange(BROWSE_ONLY_START);
    } else if (membership === 'group' && consumeMode === BROWSE_ONLY_START) {
      onConsumeModeChange(GROUP_ONLY_START);
    }
  };
  const subscriptionLabel =
    connection.consumer.status === 'subscribing'
      ? 'Subscribing'
      : connection.consumer.status === 'subscribed'
        ? 'Subscribed'
        : connection.consumer.status === 'error'
          ? 'Error'
          : 'Idle';

  return (
    <TabsContent value="consume" className="m-0 flex min-h-0 flex-1 flex-col">
      <Floater radius="panel" className="relative min-h-0 overflow-auto p-3 space-y-3">
        <div className="space-y-2">
          {/* A disabled fieldset locks the toggle while a consumer is running. */}
          <fieldset
            disabled={subscribed}
            className="flex flex-wrap items-center gap-2 disabled:opacity-60"
          >
            <Segmented
              ariaLabel="Consume mode"
              size="sm"
              options={MEMBERSHIP_OPTIONS}
              value={browse ? 'browse' : 'group'}
              onChange={handleMembershipChange}
            />
            {browse && <Badge variant="outline">Read-only — no group</Badge>}
          </fieldset>
          <p className="text-sp-11 text-sp-dim">
            {browse
              ? 'Reads partitions directly: no consumer group is joined or created and no offsets are committed.'
              : 'Joins the consumer group below and commits offsets according to the commit policy.'}
          </p>
        </div>
        {!browse && (
          <div className="space-y-2">
            <Label htmlFor="kafka-consumer-group-id" className="text-xs sp-label">
              Consumer group ID
            </Label>
            <Input
              id="kafka-consumer-group-id"
              value={connection.consumer.groupId}
              onChange={(event) => updateConsumer(connection.id, { groupId: event.target.value })}
              className="h-8 text-xs font-mono"
            />
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="kafka-consumer-topic-draft" className="text-xs sp-label">
            Topics
          </Label>
          <div className="flex flex-wrap gap-1">
            {connection.consumer.topics.map((topic, index) => (
              <Badge
                key={`${topic}-${index}`}
                variant="secondary"
                className="gap-1 font-mono"
                style={{ color: KAFKA_PINK }}
              >
                {topic}
                <button
                  type="button"
                  onClick={() => onRemoveTopic(index)}
                  aria-label={`Remove topic ${topic}`}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              id="kafka-consumer-topic-draft"
              value={topicDraft}
              onChange={(event) => setTopicDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isKeyPress(event, 'Enter')) onAddTopic();
              }}
              placeholder="topic-name"
              className="h-8 text-xs font-mono"
            />
            <Button size="sm" variant="secondary" onClick={onAddTopic}>
              Add
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2 [&>div]:min-w-0 [&>div]:flex-1 [&>div]:basis-36">
          <div className="space-y-1">
            <Label htmlFor="kafka-consume-start-position" className="text-xs sp-label">
              Start position
            </Label>
            <OptionSelect<ConsumeMode>
              id="kafka-consume-start-position"
              ariaLabel="Consume start position"
              value={consumeMode}
              onValueChange={onConsumeModeChange}
              options={startOptions}
            />
          </div>
          {consumeMode === 'last-n' && (
            <div className="space-y-1">
              <Label htmlFor="kafka-consumer-last-n" className="text-xs sp-label">
                Records per partition
              </Label>
              <Input
                id="kafka-consumer-last-n"
                type="number"
                min={1}
                value={connection.consumer.lastN ?? ''}
                placeholder={String(KAFKA_DEFAULT_BROWSE_LAST_N)}
                onChange={(event) =>
                  updateConsumer(connection.id, {
                    lastN: positiveIntOrUndefined(event.target.value),
                  })
                }
                className="h-8 text-xs font-mono"
              />
            </div>
          )}
          {browse && (
            <div className="space-y-1">
              <Label htmlFor="kafka-consumer-max-messages" className="text-xs sp-label">
                Stop after (records)
              </Label>
              <Input
                id="kafka-consumer-max-messages"
                type="number"
                min={1}
                value={connection.consumer.maxMessages ?? ''}
                placeholder="Keep streaming"
                onChange={(event) =>
                  updateConsumer(connection.id, {
                    maxMessages: positiveIntOrUndefined(event.target.value),
                  })
                }
                className="h-8 text-xs font-mono"
              />
            </div>
          )}
          {consumeMode === 'last-n' && (
            <p className="order-last basis-full text-sp-11 text-sp-dim">
              Starts each partition N records before its end, then keeps streaming new records.
            </p>
          )}
          {consumeMode === 'from-offset' && (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-seek-partition" className="text-xs sp-label">
                  Partition
                </Label>
                <Input
                  id="kafka-consumer-seek-partition"
                  value={offsetPartition}
                  onChange={(event) => setOffsetPartition(event.target.value)}
                  inputMode="numeric"
                  placeholder="0"
                  className="h-8 text-xs font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-seek-offset" className="text-xs sp-label">
                  Offset
                </Label>
                <Input
                  id="kafka-consumer-seek-offset"
                  value={offsetValue}
                  onChange={(event) => setOffsetValue(event.target.value)}
                  inputMode="numeric"
                  placeholder="0"
                  className="h-8 text-xs font-mono"
                />
              </div>
              <p className="text-sp-11 text-sp-dim col-span-2">
                Seeks every subscribed topic to this (partition, offset) via MANUAL mode.
              </p>
            </div>
          )}
          {consumeMode === 'from-timestamp' && (
            <div className="space-y-1">
              <Label htmlFor="kafka-consumer-start-time" className="text-xs sp-label">
                Start time
              </Label>
              <Input
                id="kafka-consumer-start-time"
                type="datetime-local"
                value={timestampDraft}
                onChange={(event) => setTimestampDraft(event.target.value)}
                className="h-8 text-xs font-mono"
              />
              <p className="text-sp-11 text-sp-dim">
                Seeks each partition to its first message at or after this time.
              </p>
            </div>
          )}
        </div>
        <section
          aria-labelledby="kafka-consumer-delivery"
          className="space-y-3 rounded-sp-card border border-sp-line bg-sp-surface p-3"
        >
          <h3 id="kafka-consumer-delivery" className="text-xs font-medium">
            Delivery
          </h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {!browse && (
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-commit-policy" className="text-xs sp-label">
                  Commit policy
                </Label>
                <OptionSelect<KafkaConsumerState['commitPolicy']>
                  id="kafka-consumer-commit-policy"
                  value={connection.consumer.commitPolicy}
                  onValueChange={(commitPolicy) => updateConsumer(connection.id, { commitPolicy })}
                  options={[
                    { value: 'auto', label: 'Automatic' },
                    { value: 'manual', label: 'Manual per message' },
                  ]}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="kafka-consumer-isolation" className="text-xs sp-label">
                Isolation
              </Label>
              <OptionSelect<KafkaConsumerState['isolation']>
                id="kafka-consumer-isolation"
                value={connection.consumer.isolation}
                onValueChange={(isolation) => updateConsumer(connection.id, { isolation })}
                options={[
                  { value: 'read-uncommitted', label: 'Read uncommitted' },
                  { value: 'read-committed', label: 'Read committed' },
                ]}
              />
            </div>
            {!browse && (
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-group-protocol" className="text-xs sp-label">
                  Group protocol
                </Label>
                <OptionSelect<KafkaConsumerState['groupProtocol']>
                  id="kafka-consumer-group-protocol"
                  value={connection.consumer.groupProtocol}
                  onValueChange={(groupProtocol) =>
                    updateConsumer(connection.id, { groupProtocol })
                  }
                  options={[
                    { value: 'classic', label: 'Classic' },
                    { value: 'consumer', label: 'Consumer' },
                  ]}
                />
              </div>
            )}
            {!browse && consumeMode === 'committed' && (
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-fallback" className="text-xs sp-label">
                  Missing commit fallback
                </Label>
                <OptionSelect<KafkaConsumerState['fallbackMode']>
                  id="kafka-consumer-fallback"
                  value={connection.consumer.fallbackMode}
                  onValueChange={(fallbackMode) => updateConsumer(connection.id, { fallbackMode })}
                  options={[
                    { value: 'latest', label: 'Latest' },
                    { value: 'earliest', label: 'Earliest' },
                    { value: 'fail', label: 'Fail' },
                  ]}
                />
              </div>
            )}
          </div>
        </section>
        <details className="rounded-sp-card border border-sp-line bg-sp-surface p-3">
          <summary className="cursor-pointer text-xs font-medium">Performance tuning</summary>
          <div className="grid grid-cols-1 gap-3 pt-3 md:grid-cols-2">
            {!browse && (
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-static-member" className="text-xs sp-label">
                  Static member ID
                </Label>
                <Input
                  id="kafka-consumer-static-member"
                  value={connection.consumer.groupInstanceId ?? ''}
                  onChange={(event) =>
                    updateConsumer(connection.id, {
                      groupInstanceId: event.target.value || undefined,
                    })
                  }
                  placeholder="Optional"
                />
              </div>
            )}
            {!browse && connection.consumer.groupProtocol === 'consumer' && (
              <div className="space-y-1">
                <Label htmlFor="kafka-consumer-remote-assignor" className="text-xs sp-label">
                  Remote assignor
                </Label>
                <Input
                  id="kafka-consumer-remote-assignor"
                  value={connection.consumer.groupRemoteAssignor ?? ''}
                  onChange={(event) =>
                    updateConsumer(connection.id, {
                      groupRemoteAssignor: event.target.value || undefined,
                    })
                  }
                  placeholder="uniform"
                />
              </div>
            )}
            {consumerNumericFields
              .filter(([field]) => !browse || !GROUP_ONLY_NUMERIC_FIELDS.has(field))
              .map(([field, label]) => (
                <div key={field} className="space-y-1">
                  <Label htmlFor={`kafka-consumer-${field}`} className="text-xs sp-label">
                    {label}
                  </Label>
                  <Input
                    id={`kafka-consumer-${field}`}
                    type="number"
                    min={0}
                    value={connection.consumer[field] ?? ''}
                    placeholder="Client default"
                    disabled={
                      (field === 'heartbeatIntervalMs' &&
                        connection.consumer.groupProtocol === 'consumer') ||
                      (field === 'autoCommitIntervalMs' &&
                        connection.consumer.commitPolicy === 'manual')
                    }
                    onChange={(event) =>
                      updateConsumer(connection.id, {
                        [field]: event.target.value ? Number(event.target.value) : undefined,
                      })
                    }
                  />
                </div>
              ))}
            <p className="text-sp-11 text-sp-dim md:col-span-2">
              Blank values use the native Kafka client defaults. Tune these only when your broker or
              workload requires it.
            </p>
          </div>
        </details>
        <div className="flex flex-wrap items-center gap-2 border-t border-sp-line pt-3">
          <Badge variant="outline">Subscription: {subscriptionLabel}</Badge>
          <Badge variant="outline">Stream: {consumerPaused ? 'Paused' : 'Running'}</Badge>
          <div className="ml-auto flex flex-wrap gap-2">
            {connection.consumer.status !== 'subscribed' ? (
              <Button
                onClick={onSubscribe}
                disabled={
                  connection.status !== 'connected' ||
                  connection.consumer.topics.length === 0 ||
                  offsetSpecInvalid ||
                  timestampInvalid
                }
              >
                Subscribe
              </Button>
            ) : (
              <>
                <Button variant="outline" onClick={consumerPaused ? onResume : onPause}>
                  {consumerPaused ? 'Resume consumer' : 'Pause consumer'}
                </Button>
                <Button variant="secondary" onClick={onUnsubscribe}>
                  Unsubscribe
                </Button>
              </>
            )}
          </div>
        </div>
        <KafkaPartitionControls connection={connection} />
      </Floater>
    </TabsContent>
  );
}
