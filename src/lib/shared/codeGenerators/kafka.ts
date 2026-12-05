import { pythonLiteral } from './pythonLiteral';
import { escapeJson, escapeShell } from './types';

export type KafkaCodegenSecurityProtocol = 'PLAINTEXT' | 'SSL' | 'SASL_PLAINTEXT' | 'SASL_SSL';

export interface KafkaGenerateOptions {
  /** Bootstrap brokers as typed; `{{variables}}` stay unresolved. */
  brokers: string[];
  clientId?: string;
  securityProtocol?: KafkaCodegenSecurityProtocol;
  /**
   * SASL mechanism and, for password mechanisms, the username. Passwords,
   * tokens and keys are never passed in: the snippets read them from the
   * environment.
   */
  sasl?: { mechanism: string; username?: string };
  topic?: string;
  key?: string;
  value?: string;
  /** Produce a tombstone (NULL value) instead of `value`. */
  tombstone?: boolean;
  headers?: Record<string, string>;
  acks?: 0 | 1 | -1;
  /** `none` or omitted means no compression. */
  compression?: string;
}

/**
 * Enum-typed fields are still emitted defensively (quoted / escaped): the
 * generator must stay inert even if a future caller passes unvalidated text.
 * Comments get a single line of `[A-Za-z0-9_-]` only.
 */
const commentSafe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '');

const PASSWORD_MECHANISMS = new Set(['PLAIN', 'SCRAM-SHA-256', 'SCRAM-SHA-512']);
const TOPIC_PLACEHOLDER = 'my-topic';

const usesTls = (p: KafkaCodegenSecurityProtocol | undefined) => p === 'SSL' || p === 'SASL_SSL';
const usesSasl = (o: KafkaGenerateOptions) =>
  !!o.sasl && (o.securityProtocol === 'SASL_SSL' || o.securityProtocol === 'SASL_PLAINTEXT');
const compressionOf = (o: KafkaGenerateOptions) =>
  o.compression && o.compression !== 'none' ? o.compression : undefined;
const hasHeaders = (
  o: KafkaGenerateOptions
): o is KafkaGenerateOptions & { headers: Record<string, string> } =>
  !!o.headers && Object.keys(o.headers).length > 0;

export const generateKafkaJavaScript = (o: KafkaGenerateOptions): string => {
  const compression = compressionOf(o);
  const lines: string[] = [];
  lines.push(`  clientId: "${escapeJson(o.clientId || 'restura')}"`);
  lines.push(`  brokers: ${JSON.stringify(o.brokers)}`);
  if (usesTls(o.securityProtocol)) lines.push(`  ssl: true`);
  if (usesSasl(o) && o.sasl) {
    const mech = o.sasl.mechanism;
    if (PASSWORD_MECHANISMS.has(mech)) {
      lines.push(
        `  sasl: {\n    mechanism: ${JSON.stringify(mech.toLowerCase())},\n    username: "${escapeJson(o.sasl.username ?? '')}",\n    password: process.env.KAFKA_PASSWORD,\n  }`
      );
    } else if (mech === 'OAUTHBEARER') {
      lines.push(
        `  sasl: {\n    mechanism: "oauthbearer",\n    oauthBearerProvider: async () => ({ value: process.env.KAFKA_OAUTH_TOKEN }),\n  }`
      );
    } else {
      lines.push(`  // sasl: configure ${commentSafe(mech)} for your environment`);
    }
  }

  let code = `// npm i kafkajs\n`;
  code +=
    compression && compression !== 'gzip'
      ? `// ${compression} needs a kafkajs codec package\n`
      : '';
  code += `const { Kafka${compression ? ', CompressionTypes' : ''} } = require('kafkajs');\n\n`;
  code += `const kafka = new Kafka({\n${lines.join(',\n')},\n});\n\n`;
  code += `const producer = kafka.producer();\n\n`;
  code += `async function main() {\n`;
  code += `  await producer.connect();\n`;
  const msg: string[] = [];
  if (o.key) msg.push(`key: ${JSON.stringify(o.key)}`);
  msg.push(`value: ${o.tombstone ? 'null' : JSON.stringify(o.value ?? '')}`);
  if (hasHeaders(o)) msg.push(`headers: ${JSON.stringify(o.headers)}`);
  code += `  await producer.send({\n`;
  code += `    topic: "${escapeJson(o.topic || TOPIC_PLACEHOLDER)}",\n`;
  if (o.acks !== undefined) code += `    acks: ${o.acks},\n`;
  if (compression) code += `    compression: CompressionTypes.${compressionKey(compression)},\n`;
  code += `    messages: [{ ${msg.join(', ')} }],\n`;
  code += `  });\n`;
  code += `  await producer.disconnect();\n`;
  code += `}\n\n`;
  code += `main().catch(console.error);\n`;
  return code;
};

function compressionKey(c: string): string {
  switch (c) {
    case 'gzip':
      return 'GZIP';
    case 'snappy':
      return 'Snappy';
    case 'lz4':
      return 'LZ4';
    case 'zstd':
      return 'ZSTD';
    default:
      return 'None';
  }
}

export const generateKafkaPython = (o: KafkaGenerateOptions): string => {
  const compression = compressionOf(o);
  const conf: string[] = [];
  conf.push(`"bootstrap.servers": ${JSON.stringify(o.brokers.join(','))}`);
  if (o.clientId) conf.push(`"client.id": ${JSON.stringify(o.clientId)}`);
  if (o.securityProtocol && o.securityProtocol !== 'PLAINTEXT') {
    conf.push(`"security.protocol": ${JSON.stringify(o.securityProtocol)}`);
  }
  let needsOs = false;
  let note = '';
  if (usesSasl(o) && o.sasl) {
    const mech = o.sasl.mechanism;
    if (PASSWORD_MECHANISMS.has(mech)) {
      needsOs = true;
      conf.push(`"sasl.mechanisms": ${JSON.stringify(mech)}`);
      conf.push(`"sasl.username": ${JSON.stringify(o.sasl.username ?? '')}`);
      conf.push(`"sasl.password": os.environ["KAFKA_PASSWORD"]`);
    } else if (mech === 'OAUTHBEARER') {
      conf.push(`"sasl.mechanisms": "OAUTHBEARER"`);
      note = '# Supply a token with the "oauth_cb" config callback.\n';
    } else {
      note = `# Configure ${commentSafe(mech)} SASL for your environment.\n`;
    }
  }
  if (o.acks !== undefined)
    conf.push(`"acks": ${JSON.stringify(o.acks === -1 ? 'all' : String(o.acks))}`);
  if (compression) conf.push(`"compression.type": ${JSON.stringify(compression)}`);

  let code = `# pip install confluent-kafka\n`;
  code += needsOs ? `import os\n\n` : '';
  code += `from confluent_kafka import Producer\n\n`;
  code += note;
  code += `producer = Producer({\n${conf.map((c) => `    ${c},`).join('\n')}\n})\n\n`;
  code += `def on_delivery(err, msg):\n`;
  code += `    if err:\n`;
  code += `        print("Delivery failed:", err)\n`;
  code += `    else:\n`;
  code += `        print(f"Delivered to {msg.topic()} [{msg.partition()}] @ {msg.offset()}")\n\n`;
  const args: string[] = [JSON.stringify(o.topic || TOPIC_PLACEHOLDER)];
  if (o.key) args.push(`key=${JSON.stringify(o.key)}`);
  args.push(`value=${o.tombstone ? 'None' : JSON.stringify(o.value ?? '')}`);
  if (hasHeaders(o)) args.push(`headers=${pythonLiteral(o.headers)}`);
  args.push('on_delivery=on_delivery');
  code += `producer.produce(\n${args.map((a) => `    ${a},`).join('\n')}\n)\n`;
  code += `producer.flush()\n`;
  return code;
};

export const generateKafkaKcat = (o: KafkaGenerateOptions): string => {
  const parts: string[] = ['kcat -P', `-b ${escapeShell(o.brokers.join(','))}`];
  parts.push(`-t ${escapeShell(o.topic || TOPIC_PLACEHOLDER)}`);
  if (o.clientId) parts.push(`-X ${escapeShell(`client.id=${o.clientId}`)}`);
  if (o.securityProtocol && o.securityProtocol !== 'PLAINTEXT') {
    parts.push(`-X ${escapeShell(`security.protocol=${o.securityProtocol}`)}`);
  }
  if (usesSasl(o) && o.sasl) {
    const mech = o.sasl.mechanism;
    if (PASSWORD_MECHANISMS.has(mech)) {
      parts.push(`-X ${escapeShell(`sasl.mechanisms=${mech}`)}`);
      parts.push(`-X ${escapeShell(`sasl.username=${o.sasl.username ?? ''}`)}`);
      parts.push(`-X "sasl.password=$KAFKA_PASSWORD"`);
    } else {
      parts.push(`-X ${escapeShell(`sasl.mechanisms=${mech}`)}`);
    }
  }
  if (o.acks !== undefined) parts.push(`-X acks=${o.acks === -1 ? 'all' : o.acks}`);
  const compression = compressionOf(o);
  if (compression) parts.push(`-z ${escapeShell(compression)}`);
  if (o.key) parts.push(`-k ${escapeShell(o.key)}`);
  if (hasHeaders(o)) {
    for (const [k, v] of Object.entries(o.headers)) parts.push(`-H ${escapeShell(`${k}=${v}`)}`);
  }
  // -Z sends an empty message as NULL: a tombstone.
  if (o.tombstone) parts.push('-Z');
  const value = o.tombstone ? '' : (o.value ?? '');
  return `printf '%s' ${escapeShell(value)} | \\\n  ${parts.join(' \\\n  ')}\n`;
};

export const kafkaCodeGenerators = {
  javascript: { name: 'Node.js (kafkajs)', generate: generateKafkaJavaScript },
  python: { name: 'Python (confluent-kafka)', generate: generateKafkaPython },
  kcat: { name: 'kcat', generate: generateKafkaKcat },
};

export type KafkaCodeGeneratorType = keyof typeof kafkaCodeGenerators;
