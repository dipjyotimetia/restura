import { Code2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ProtocolCodeDialog } from '@/components/shared/ProtocolCodeDialog';
import { isKafkaPasswordSasl, type KafkaConnection } from '@/features/kafka/store/useKafkaStore';
import { type KafkaGenerateOptions, kafkaCodeGenerators } from '@/lib/shared/codeGenerators/kafka';

export interface KafkaCodeSample {
  key: string;
  value: string;
  tombstone: boolean;
  headers: ReadonlyArray<{ key: string; value: string; enabled: boolean }>;
}

/**
 * Shapes a Kafka connection + produce draft for the code generators. Only the
 * SASL mechanism and username cross over: passwords, tokens and keys are
 * secret handles in the renderer and the snippets read them from the
 * environment instead.
 */
export function kafkaCodegenOptions(
  connection: KafkaConnection,
  sample: KafkaCodeSample
): KafkaGenerateOptions {
  const sasl = connection.auth.sasl;
  const headers = Object.fromEntries(
    sample.headers.filter((h) => h.enabled && h.key.trim()).map((h) => [h.key.trim(), h.value])
  );
  return {
    brokers: connection.bootstrapBrokers,
    ...(connection.clientId ? { clientId: connection.clientId } : {}),
    securityProtocol: connection.auth.securityProtocol,
    ...(sasl
      ? {
          sasl: isKafkaPasswordSasl(sasl)
            ? { mechanism: sasl.mechanism, username: sasl.username }
            : { mechanism: sasl.mechanism },
        }
      : {}),
    ...(connection.defaultTopic ? { topic: connection.defaultTopic } : {}),
    ...(sample.key ? { key: sample.key } : {}),
    ...(sample.tombstone ? { tombstone: true } : { value: sample.value }),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    acks: connection.idempotent ? -1 : connection.acks,
    compression: connection.compression,
  };
}

/** Icon button in the Kafka target bar that opens the code dialog. */
export function KafkaCodeButton({
  connection,
  sample,
}: {
  connection: KafkaConnection;
  sample: KafkaCodeSample;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => kafkaCodegenOptions(connection, sample), [connection, sample]);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Generate code"
        title="Generate producer code for this connection"
        className="h-7 w-7 inline-flex items-center justify-center shrink-0 rounded-sp-btn text-sp-muted hover:text-sp-text hover:bg-sp-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
      >
        <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <ProtocolCodeDialog
        open={open}
        onOpenChange={setOpen}
        title="Generate Kafka producer code"
        description="Uses the connection and produce draft as typed: {{variables}} stay unresolved. Passwords and tokens are read from environment variables, never copied into the snippet."
        generators={kafkaCodeGenerators}
        options={options}
      />
    </>
  );
}
