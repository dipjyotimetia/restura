import { Code2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ProtocolCodeDialog } from '@/components/shared/ProtocolCodeDialog';
import type { MqttConnection, MqttQoS } from '@/features/mqtt/store/useMqttStore';
import { type MqttGenerateOptions, mqttCodeGenerators } from '@/lib/shared/codeGenerators/mqtt';

export interface MqttCodeSample {
  topic: string;
  payload: string;
  qos: MqttQoS;
  retain: boolean;
}

/**
 * Shapes an MQTT connection + publish draft for the code generators. The
 * password is a stored secret: only whether one is set crosses over, and the
 * snippets read it from the environment.
 */
export function mqttCodegenOptions(
  connection: MqttConnection,
  sample: MqttCodeSample
): MqttGenerateOptions {
  const subscriptions = connection.subscriptions.map((s) => s.topicFilter).filter(Boolean);
  return {
    brokerUrl: connection.brokerUrl,
    ...(connection.clientId ? { clientId: connection.clientId } : {}),
    protocolVersion: connection.protocolVersion === 5 ? 5 : 4,
    ...(connection.username ? { username: connection.username } : {}),
    hasPassword: Boolean(connection.password),
    keepalive: connection.keepalive,
    cleanStart: connection.cleanStart,
    ...(sample.topic ? { topic: sample.topic } : {}),
    payload: sample.payload,
    qos: sample.qos,
    retain: sample.retain,
    ...(subscriptions.length > 0 ? { subscriptions } : {}),
  };
}

/** Icon button in the MQTT target bar that opens the code dialog. */
export function MqttCodeButton({
  connection,
  sample,
}: {
  connection: MqttConnection;
  sample: MqttCodeSample;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => mqttCodegenOptions(connection, sample), [connection, sample]);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Generate code"
        title="Generate client code for this connection"
        className="h-7 w-7 inline-flex items-center justify-center shrink-0 rounded-sp-btn text-sp-muted hover:text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <ProtocolCodeDialog
        open={open}
        onOpenChange={setOpen}
        title="Generate MQTT client code"
        description="Uses the connection and publish draft as typed: {{variables}} stay unresolved. The password is read from the MQTT_PASSWORD environment variable, never copied into the snippet."
        generators={mqttCodeGenerators}
        options={options}
      />
    </>
  );
}
