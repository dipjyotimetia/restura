import { Trash2 } from 'lucide-react';
import { useId } from 'react';
import { OPTION_GRID, OptionField, OptionToggle } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TabsContent } from '@/components/ui/tabs';
import type {
  MqttQoS,
  MqttSubscription,
  MqttSubscriptionOptions,
} from '@/features/mqtt/store/useMqttStore';
import { isKeyPress } from '@/lib/shared/ime';
import { FIELD_CLASS, NumberField, QosField } from './mqttUi';

interface MqttSubscriptionsPanelProps {
  /** MQTT 5 subscription options are only offered on v5 connections. */
  isV5?: boolean;
  subOptions?: MqttSubscriptionOptions;
  onSubOptionsChange?: (options: MqttSubscriptionOptions) => void;
  subIdentifier?: number | undefined;
  onSubIdentifierChange?: (id: number | undefined) => void;
  isConnected: boolean;
  onSubscribe: () => void;
  onUnsubscribe: (topicFilter: string) => void;
  onSubQosChange: (qos: MqttQoS) => void;
  onSubTopicChange: (topic: string) => void;
  subQos: MqttQoS;
  subTopic: string;
  subscriptions: MqttSubscription[];
}

function statusText(subscription: MqttSubscription, isConnected: boolean): string {
  if (!isConnected) return 'Subscribes on connect';
  if (subscription.status === 'subscribing') return 'Subscribing';
  return subscription.status === 'error' ? 'Failed' : 'Subscribed';
}

/** Subscribe controls and active-subscription management; manager calls stay in the client shell. */
export function MqttSubscriptionsPanel({
  isV5 = false,
  subOptions = {},
  onSubOptionsChange,
  subIdentifier,
  onSubIdentifierChange,
  isConnected,
  onSubscribe,
  onUnsubscribe,
  onSubQosChange,
  onSubTopicChange,
  subQos,
  subTopic,
  subscriptions,
}: MqttSubscriptionsPanelProps) {
  const retainHandlingId = useId();
  const canSubscribe = isConnected && !!subTopic.trim();
  return (
    <TabsContent value="subscribe" className="m-0 min-h-0 flex-1 space-y-3 overflow-auto p-3">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <OptionField label="Topic filter" htmlFor="mqtt-sub-topic" className="flex-1 basis-52">
          <Input
            id="mqtt-sub-topic"
            value={subTopic}
            onChange={(event) => onSubTopicChange(event.target.value)}
            onKeyDown={(event) => {
              if (isKeyPress(event, 'Enter') && canSubscribe) onSubscribe();
            }}
            placeholder="restura/+/temp or sensors/#"
            className={FIELD_CLASS}
          />
        </OptionField>
        <QosField id="mqtt-sub-qos" value={subQos} onChange={onSubQosChange} className="w-40" />
        <Button variant="outline" onClick={onSubscribe} disabled={!canSubscribe}>
          Subscribe
        </Button>
      </div>

      {isV5 && onSubOptionsChange && (
        <details>
          <summary className="cursor-pointer sp-label">MQTT 5 options</summary>
          <div className="space-y-2 pt-2">
            <div className={OPTION_GRID}>
              <OptionField label="Retain handling" htmlFor={retainHandlingId}>
                <Select
                  value={String(subOptions.retainHandling ?? 0)}
                  onValueChange={(value) =>
                    onSubOptionsChange({
                      ...subOptions,
                      retainHandling: value === '0' ? undefined : (Number(value) as 1 | 2),
                    })
                  }
                >
                  <SelectTrigger id={retainHandlingId} className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">Send retained messages on subscribe</SelectItem>
                    <SelectItem value="1">Only for a new subscription</SelectItem>
                    <SelectItem value="2">Never send retained messages</SelectItem>
                  </SelectContent>
                </Select>
              </OptionField>
              <NumberField
                label="Subscription ID"
                min={1}
                value={subIdentifier}
                onChange={(id) => onSubIdentifierChange?.(id)}
              />
            </div>
            <OptionToggle
              label="No local"
              help="Do not receive messages that this client published."
              checked={subOptions.noLocal === true}
              onChange={(on) => onSubOptionsChange({ ...subOptions, noLocal: on || undefined })}
            />
            <OptionToggle
              label="Retain as published"
              help="Keep the retain flag that the publisher set, instead of clearing it."
              checked={subOptions.retainAsPublished === true}
              onChange={(on) =>
                onSubOptionsChange({ ...subOptions, retainAsPublished: on || undefined })
              }
            />
          </div>
        </details>
      )}

      {subscriptions.length > 0 && (
        <ul aria-label="Subscriptions">
          {subscriptions.map((subscription) => (
            <li
              key={subscription.topicFilter}
              className="flex min-h-8 items-center gap-4 rounded-sp-btn px-2 text-sp-12 text-sp-muted hover:bg-sp-hover"
            >
              <span className="min-w-0 truncate font-mono text-sp-text">
                {subscription.topicFilter}
              </span>
              <span
                className={
                  isConnected && subscription.status === 'error' ? 'text-danger' : undefined
                }
              >
                {statusText(subscription, isConnected)}
              </span>
              {subscription.grantedQos !== undefined && <span>QoS {subscription.grantedQos}</span>}
              {subscription.subscriptionIdentifier !== undefined && (
                <span>ID {subscription.subscriptionIdentifier}</span>
              )}
              {subscription.options?.noLocal && <span>No local</span>}
              <button
                type="button"
                className="ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-sp-btn text-sp-dim hover:bg-sp-hover hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
                onClick={() => onUnsubscribe(subscription.topicFilter)}
                aria-label={`Unsubscribe ${subscription.topicFilter}`}
                title="Unsubscribe"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </TabsContent>
  );
}
