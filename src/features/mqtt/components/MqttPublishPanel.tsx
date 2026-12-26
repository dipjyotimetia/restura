import { useState } from 'react';
import { ComposeFooter } from '@/components/shared/messageLog/ComposeBox';
import { MessageTemplateList } from '@/components/shared/messageTemplates/MessageTemplateList';
import { OptionField, OptionToggle } from '@/components/shared/StreamSplit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CountToggle } from '@/components/ui/spatial';
import { TabsContent } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { MqttPayloadFormat } from '@/features/mqtt/lib/mqttPayload';
import type { MqttConnection, MqttQoS } from '@/features/mqtt/store/useMqttStore';
import {
  type MqttPublishTemplate,
  newTemplateId,
  nextTemplateName,
} from '@/lib/shared/streaming/messageTemplates';
import {
  MqttPayloadFormatField,
  MqttPublishProperties,
  type MqttPublishSettings,
} from './MqttPublishOptions';
import { FIELD_CLASS, QosField } from './mqttUi';

export interface MqttPublishDraft {
  topic: string;
  payload: string;
  qos: MqttQoS;
  retain: boolean;
}

const PAYLOAD_PLACEHOLDER: Partial<Record<MqttPayloadFormat, string>> = {
  hex: 'de ad be ef',
  base64: '3q2+7w==',
};

interface MqttPublishPanelProps {
  connection: MqttConnection;
  draft: MqttPublishDraft;
  onDraftChange: (patch: Partial<MqttPublishDraft>) => void;
  settings: MqttPublishSettings;
  onSettingsChange: (settings: MqttPublishSettings) => void;
  onTemplatesChange: (templates: MqttPublishTemplate[]) => void;
  /** Why the last publish failed. */
  error: string | null;
  /** An MQTT 5 request is waiting for its reply. */
  requestPending: boolean;
  onPublish: () => void;
  onPublishTemplate: (template: MqttPublishTemplate) => void;
  onRequest: () => void;
  onCancelRequest: () => void;
}

/** What to publish next, with the saved messages and the reason the last one failed. */
export function MqttPublishPanel({
  connection,
  draft,
  onDraftChange,
  settings,
  onSettingsChange,
  onTemplatesChange,
  error,
  requestPending,
  onPublish,
  onPublishTemplate,
  onRequest,
  onCancelRequest,
}: MqttPublishPanelProps) {
  const [savedOpen, setSavedOpen] = useState(false);
  const isV5 = connection.protocolVersion === 5;
  const isConnected = connection.status === 'connected';
  const canPublish = isConnected && !!draft.topic;
  const templates = connection.templates ?? [];

  return (
    <TabsContent value="publish" className="m-0 flex min-h-0 flex-1 flex-col">
      {savedOpen && (
        <MessageTemplateList<MqttPublishTemplate>
          templates={templates}
          onChange={onTemplatesChange}
          onLoad={({ topic, payload, qos, retain }) =>
            onDraftChange({ topic, payload, qos, retain })
          }
          onSend={onPublishTemplate}
          createFromComposer={() =>
            draft.topic.trim()
              ? { id: newTemplateId(), name: nextTemplateName(templates, 'Message'), ...draft }
              : null
          }
          canSend={isConnected}
          describe={(t) => (t.retain ? `${t.topic} (retained)` : t.topic)}
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-auto p-3">
        <div className="flex shrink-0 flex-wrap items-end gap-x-3 gap-y-2">
          <OptionField label="Topic" htmlFor="mqtt-pub-topic" className="flex-1 basis-52">
            <Input
              id="mqtt-pub-topic"
              value={draft.topic}
              onChange={(event) => onDraftChange({ topic: event.target.value })}
              placeholder="restura/test"
              className={FIELD_CLASS}
            />
          </OptionField>
          <QosField
            id="mqtt-pub-qos"
            value={draft.qos}
            onChange={(qos) => onDraftChange({ qos })}
            className="w-40"
          />
          <MqttPayloadFormatField
            value={settings.format}
            onChange={(format) => onSettingsChange({ ...settings, format })}
            className="w-32"
          />
          <OptionToggle
            label="Retain on broker"
            checked={draft.retain}
            onChange={(retain) => onDraftChange({ retain })}
          />
        </div>
        <OptionField
          label="Payload"
          htmlFor="mqtt-pub-payload"
          className="flex min-h-24 flex-1 flex-col"
        >
          <Textarea
            id="mqtt-pub-payload"
            value={draft.payload}
            onChange={(event) => onDraftChange({ payload: event.target.value })}
            onKeyDown={(event) => {
              // Ctrl/Cmd+Enter publishes, matching the WebSocket / Socket.IO composers.
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                if (canPublish) onPublish();
              }
            }}
            className="min-h-0 flex-1 resize-none font-mono text-xs"
            placeholder={PAYLOAD_PLACEHOLDER[settings.format]}
          />
        </OptionField>
        {isV5 && (
          <div className="shrink-0">
            <MqttPublishProperties
              settings={settings}
              onChange={onSettingsChange}
              serverTopicAliasMaximum={connection.serverTopicAliasMaximum}
            />
          </div>
        )}
      </div>
      <ComposeFooter
        live={isConnected}
        action="Publish"
        onAction={onPublish}
        disabled={!canPublish}
        options={
          <>
            <CountToggle
              label="Saved"
              count={templates.length}
              expanded={savedOpen}
              onToggle={() => setSavedOpen(!savedOpen)}
            />
            {error && (
              <p role="alert" className="min-w-0 text-sp-12 text-danger">
                {error}
              </p>
            )}
          </>
        }
        secondary={
          isV5 &&
          (requestPending ? (
            <Button variant="outline" size="sm" onClick={onCancelRequest}>
              Cancel request
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={onRequest}
              disabled={!canPublish}
              title="Publish with a response topic and correlation data, then wait for the reply"
            >
              Request
            </Button>
          ))
        }
      />
    </TabsContent>
  );
}
