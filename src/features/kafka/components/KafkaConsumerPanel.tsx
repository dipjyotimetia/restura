import type { Dispatch, SetStateAction } from 'react';
import { OPTION_GRID, OptionField, OptionSection } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { HelpTip, Segmented } from '@/components/ui/spatial';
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
import { ChipList, FIELD_CLASS, LabeledInput } from './shared';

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

/** What a start position does when its name does not say it. */
const START_HELP: Partial<Record<ConsumeMode, string>> = {
  'last-n': 'Starts each partition this many records before its end, then keeps reading new ones.',
  'from-offset': 'Reads this one partition of every topic, from this offset.',
  'from-timestamp': 'Starts each partition at its first record at or after this time.',
};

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
  const status = connection.consumer.status;
  const isGroupProtocolConsumer = connection.consumer.groupProtocol === 'consumer';

  return (
    <TabsContent value="consume" className="m-0 flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3">
        <div className="flex items-center gap-1">
          {/* A disabled fieldset locks the toggle while a consumer is running. */}
          <fieldset disabled={subscribed} className="disabled:opacity-60">
            <Segmented
              ariaLabel="Consume mode"
              size="sm"
              options={MEMBERSHIP_OPTIONS}
              value={browse ? 'browse' : 'group'}
              onChange={handleMembershipChange}
            />
          </fieldset>
          <HelpTip label="Consume mode">
            Browse reads without joining a group or committing offsets. Consumer group joins the
            group and commits offsets.
          </HelpTip>
        </div>

        <OptionField label="Topics" htmlFor="kafka-consumer-topic-draft">
          <ChipList
            items={connection.consumer.topics}
            removeLabel={(topic) => `Remove topic ${topic}`}
            onRemove={onRemoveTopic}
          />
          <div className="flex gap-2">
            <Input
              id="kafka-consumer-topic-draft"
              value={topicDraft}
              onChange={(event) => setTopicDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isKeyPress(event, 'Enter')) onAddTopic();
              }}
              placeholder="topic-name"
              className={FIELD_CLASS}
            />
            <Button variant="outline" onClick={onAddTopic} disabled={!topicDraft.trim()}>
              Add topic
            </Button>
          </div>
        </OptionField>

        <div className={OPTION_GRID}>
          {!browse && (
            <LabeledInput
              label="Consumer group ID"
              id="kafka-consumer-group-id"
              value={connection.consumer.groupId}
              onValueChange={(groupId) => updateConsumer(connection.id, { groupId })}
            />
          )}
          <OptionField
            label="Start position"
            htmlFor="kafka-consume-start-position"
            help={START_HELP[consumeMode]}
          >
            <OptionSelect<ConsumeMode>
              id="kafka-consume-start-position"
              ariaLabel="Consume start position"
              value={consumeMode}
              onValueChange={onConsumeModeChange}
              options={startOptions}
            />
          </OptionField>
          {consumeMode === 'last-n' && (
            <LabeledInput
              label="Records per partition"
              id="kafka-consumer-last-n"
              type="number"
              min={1}
              value={connection.consumer.lastN ?? ''}
              placeholder={String(KAFKA_DEFAULT_BROWSE_LAST_N)}
              onValueChange={(raw) =>
                updateConsumer(connection.id, { lastN: positiveIntOrUndefined(raw) })
              }
            />
          )}
          {consumeMode === 'from-offset' && (
            <>
              <LabeledInput
                label="Partition"
                id="kafka-consumer-seek-partition"
                value={offsetPartition}
                onValueChange={setOffsetPartition}
                inputMode="numeric"
              />
              <LabeledInput
                label="Offset"
                id="kafka-consumer-seek-offset"
                value={offsetValue}
                onValueChange={setOffsetValue}
                inputMode="numeric"
              />
            </>
          )}
          {consumeMode === 'from-timestamp' && (
            <LabeledInput
              label="Start time"
              id="kafka-consumer-start-time"
              type="datetime-local"
              value={timestampDraft}
              onValueChange={setTimestampDraft}
            />
          )}
          {browse ? (
            <LabeledInput
              label="Stop after (records)"
              id="kafka-consumer-max-messages"
              type="number"
              min={1}
              value={connection.consumer.maxMessages ?? ''}
              placeholder="No limit"
              onValueChange={(raw) =>
                updateConsumer(connection.id, { maxMessages: positiveIntOrUndefined(raw) })
              }
            />
          ) : (
            <OptionField label="Commit offsets" htmlFor="kafka-consumer-commit-policy">
              <OptionSelect<KafkaConsumerState['commitPolicy']>
                id="kafka-consumer-commit-policy"
                value={connection.consumer.commitPolicy}
                onValueChange={(commitPolicy) => updateConsumer(connection.id, { commitPolicy })}
                options={[
                  { value: 'auto', label: 'Automatically' },
                  { value: 'manual', label: 'One message at a time' },
                ]}
              />
            </OptionField>
          )}
        </div>

        <KafkaPartitionControls connection={connection} />

        <details>
          <summary className="cursor-pointer sp-label">Advanced</summary>
          <div className="space-y-4 pt-3">
            <div className={OPTION_GRID}>
              <OptionField label="Isolation" htmlFor="kafka-consumer-isolation">
                <OptionSelect<KafkaConsumerState['isolation']>
                  id="kafka-consumer-isolation"
                  value={connection.consumer.isolation}
                  onValueChange={(isolation) => updateConsumer(connection.id, { isolation })}
                  options={[
                    { value: 'read-uncommitted', label: 'Read uncommitted' },
                    { value: 'read-committed', label: 'Read committed' },
                  ]}
                />
              </OptionField>
              {!browse && (
                <>
                  {consumeMode === 'committed' && (
                    <OptionField
                      label="If no offset is committed"
                      htmlFor="kafka-consumer-fallback"
                    >
                      <OptionSelect<KafkaConsumerState['fallbackMode']>
                        id="kafka-consumer-fallback"
                        value={connection.consumer.fallbackMode}
                        onValueChange={(fallbackMode) =>
                          updateConsumer(connection.id, { fallbackMode })
                        }
                        options={[
                          { value: 'latest', label: 'Start at the latest' },
                          { value: 'earliest', label: 'Start at the earliest' },
                          { value: 'fail', label: 'Fail' },
                        ]}
                      />
                    </OptionField>
                  )}
                  <OptionField label="Group protocol" htmlFor="kafka-consumer-group-protocol">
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
                  </OptionField>
                  {isGroupProtocolConsumer && (
                    <LabeledInput
                      label="Remote assignor"
                      id="kafka-consumer-remote-assignor"
                      value={connection.consumer.groupRemoteAssignor ?? ''}
                      onValueChange={(value) =>
                        updateConsumer(connection.id, { groupRemoteAssignor: value || undefined })
                      }
                      placeholder="uniform"
                    />
                  )}
                  <LabeledInput
                    label="Static member ID"
                    id="kafka-consumer-static-member"
                    value={connection.consumer.groupInstanceId ?? ''}
                    onValueChange={(value) =>
                      updateConsumer(connection.id, { groupInstanceId: value || undefined })
                    }
                  />
                </>
              )}
            </div>
            <OptionSection
              title="Performance"
              aside={<HelpTip label="Performance">Blank fields use the client defaults.</HelpTip>}
            >
              <div className={OPTION_GRID}>
                {consumerNumericFields
                  .filter(([field]) => !browse || !GROUP_ONLY_NUMERIC_FIELDS.has(field))
                  .map(([field, label]) => (
                    <LabeledInput
                      key={field}
                      label={label}
                      id={`kafka-consumer-${field}`}
                      type="number"
                      min={0}
                      value={connection.consumer[field] ?? ''}
                      disabled={
                        (field === 'heartbeatIntervalMs' && isGroupProtocolConsumer) ||
                        (field === 'autoCommitIntervalMs' &&
                          connection.consumer.commitPolicy === 'manual')
                      }
                      onValueChange={(raw) =>
                        updateConsumer(connection.id, { [field]: raw ? Number(raw) : undefined })
                      }
                    />
                  ))}
              </div>
            </OptionSection>
          </div>
        </details>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 px-2 py-1.5 text-sp-12">
        {/* Only what the buttons on the right cannot say. */}
        <p role="status" className={status === 'error' ? 'text-danger' : 'text-sp-muted'}>
          {status === 'subscribing'
            ? 'Subscribing'
            : status === 'error'
              ? 'The subscription failed. The log says why.'
              : subscribed && consumerPaused
                ? 'Paused'
                : ''}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {subscribed ? (
            <>
              <Button size="sm" variant="outline" onClick={consumerPaused ? onResume : onPause}>
                {consumerPaused ? 'Resume consumer' : 'Pause consumer'}
              </Button>
              <Button size="sm" variant="outline" onClick={onUnsubscribe}>
                Unsubscribe
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant={connection.status === 'connected' ? 'default' : 'outline'}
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
          )}
        </div>
      </div>
    </TabsContent>
  );
}
