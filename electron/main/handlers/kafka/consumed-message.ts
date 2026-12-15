/**
 * Shape a consumed Kafka record for the renderer: decoded key / value (Schema
 * Registry aware), headers, a manual-commit token, and secret-variable values
 * scrubbed (#890).
 */
import { randomUUID } from 'node:crypto';
import type * as KafkaLib from '@platformatic/kafka';
import type { WebContents } from 'electron';
import { KAFKA_CHANNEL, kafkaChannel } from '../../../shared/kafka-channels';
import { emitToEntry } from '../../ipc/stream-registry';
import type { GrowingSecretRedactor } from '../../security/ws-handshake-auth';
import { decodeDisplayField, headersFromMap } from '../kafka-serde';
import type { KafkaRegistryClient } from './registry';
import { redactKafkaMessage } from './secret-vars';

type AppMessage = KafkaLib.Message<Buffer, Buffer, Buffer, Buffer>;

/** The slice of a live connection that delivers consumed records. */
export interface ConsumedMessageHost {
  connectionId: string;
  webContentsId: number;
  wc?: WebContents;
  registry?: KafkaRegistryClient;
  manualCommit: boolean;
  pendingCommits: Map<string, AppMessage>;
  redactor?: GrowingSecretRedactor;
}

/** Emit one record; false when the delivery was cancelled or the connection replaced. */
export async function emitConsumedMessage(
  entry: ConsumedMessageHost,
  msg: AppMessage,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<boolean> {
  const key = msg.key == null ? undefined : await decodeDisplayField(entry.registry, msg.key);
  const value =
    msg.value == null
      ? { value: '', encoding: 'utf8' as const }
      : await decodeDisplayField(entry.registry, msg.value);
  if (signal?.aborted || !isCurrent()) return false;
  let commitToken: string | undefined;
  if (entry.manualCommit) {
    commitToken = randomUUID();
    entry.pendingCommits.set(commitToken, msg);
    while (entry.pendingCommits.size > 1000) {
      const oldest = entry.pendingCommits.keys().next().value;
      if (oldest) entry.pendingCommits.delete(oldest);
      else break;
    }
  }
  const event = redactKafkaMessage(
    {
      topic: msg.topic,
      partition: msg.partition,
      offset: msg.offset.toString(),
      ...(key ? { key: key.value, keyEncoding: key.encoding } : {}),
      ...(key?.schema ? { keySchema: key.schema } : {}),
      value: value.value,
      valueEncoding: value.encoding,
      ...(value.schema ? { valueSchema: value.schema } : {}),
      ...(msg.value == null ? { tombstone: true } : {}),
      headers: headersFromMap(msg.headers),
      binaryHeaders: Array.from(msg.headers ?? [], ([headerKey, headerValue]) => ({
        key: headerKey.toString('base64'),
        value: headerValue.toString('base64'),
      })),
      timestamp: typeof msg.timestamp === 'bigint' ? Number(msg.timestamp) : Date.now(),
      ...(commitToken ? { commitToken } : {}),
    },
    entry.redactor
  );
  emitToEntry(entry, kafkaChannel(KAFKA_CHANNEL.MESSAGE, entry.connectionId), event);
  return true;
}
