import { useId } from 'react';
import { DraftNumberInput } from '@/components/shared/DraftNumberInput';
import { OPTION_GRID, OptionField, OptionToggle } from '@/components/shared/StreamSplit';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { MQTT_PAYLOAD_FORMATS, type MqttPayloadFormat } from '@/features/mqtt/lib/mqttPayload';
import { FIELD_CLASS, NumberField, TextField } from './mqttUi';

/** Composer-only publish settings (payload format + MQTT 5 extras + request mode). */
export interface MqttPublishSettings {
  format: MqttPayloadFormat;
  contentType?: string;
  messageExpiryInterval?: number;
  payloadFormatIndicator?: boolean;
  topicAlias?: number;
  responseTopic?: string;
  correlationData?: string;
  /** Request/response timeout (ms) for the Request action. */
  requestTimeoutMs: number;
}

export const DEFAULT_PUBLISH_SETTINGS: MqttPublishSettings = {
  format: 'text',
  requestTimeoutMs: 10_000,
};

export function MqttPayloadFormatField({
  value,
  onChange,
  className,
}: {
  value: MqttPayloadFormat;
  onChange: (format: MqttPayloadFormat) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <OptionField label="Payload format" htmlFor={id} {...(className ? { className } : {})}>
      <Select value={value} onValueChange={(next) => onChange(next as MqttPayloadFormat)}>
        <SelectTrigger id={id} className="h-8 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {MQTT_PAYLOAD_FORMATS.map((f) => (
            <SelectItem key={f.value} value={f.value}>
              {f.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </OptionField>
  );
}

/** MQTT 5 publish properties, folded away: most publishes need none of them. */
export function MqttPublishProperties({
  settings,
  onChange,
  serverTopicAliasMaximum,
}: {
  settings: MqttPublishSettings;
  onChange: (settings: MqttPublishSettings) => void;
  /** CONNACK Topic Alias Maximum; undefined/0 = the broker accepts none. */
  serverTopicAliasMaximum: number | undefined;
}) {
  const patch = (next: Partial<MqttPublishSettings>): void => onChange({ ...settings, ...next });
  const timeoutId = useId();
  return (
    <details>
      <summary className="cursor-pointer sp-label">MQTT 5 properties</summary>
      <div className="space-y-2 pt-2">
        <div className={OPTION_GRID}>
          <TextField
            label="Content type"
            value={settings.contentType}
            onChange={(contentType) => patch({ contentType })}
            placeholder="application/json"
          />
          <NumberField
            label="Message expiry (s)"
            value={settings.messageExpiryInterval}
            onChange={(messageExpiryInterval) => patch({ messageExpiryInterval })}
          />
          <NumberField
            label={
              serverTopicAliasMaximum
                ? `Topic alias (1 to ${serverTopicAliasMaximum})`
                : 'Topic alias'
            }
            help={
              serverTopicAliasMaximum
                ? undefined
                : 'Works only when the broker offers topic aliases on connect. This one has not.'
            }
            min={1}
            value={settings.topicAlias}
            onChange={(topicAlias) => patch({ topicAlias })}
          />
          <TextField
            label="Response topic"
            value={settings.responseTopic}
            onChange={(responseTopic) => patch({ responseTopic })}
            placeholder="Automatic for a request"
          />
          <TextField
            label="Correlation data"
            value={settings.correlationData}
            onChange={(correlationData) => patch({ correlationData })}
            placeholder="Automatic for a request"
          />
          <OptionField label="Request timeout (ms)" htmlFor={timeoutId}>
            <DraftNumberInput
              id={timeoutId}
              min={100}
              value={settings.requestTimeoutMs}
              toSaved={(ms) => ms || undefined}
              onValueChange={(requestTimeoutMs) => patch({ requestTimeoutMs })}
              className={FIELD_CLASS}
            />
          </OptionField>
        </div>
        <OptionToggle
          label="Mark the payload as UTF-8 text"
          checked={settings.payloadFormatIndicator === true}
          onChange={(on) => patch({ payloadFormatIndicator: on || undefined })}
        />
      </div>
    </details>
  );
}
