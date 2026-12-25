/**
 * Composer drafts for the Kafka, MQTT (#984), WebSocket and Socket.IO (#1209)
 * panels, keyed by connection id.
 *
 * The produce / publish / subscribe forms keep their text in component state.
 * Three flows need it outside the component:
 *
 *  - Save to collection: the tab bar dialog reads the live draft to capture
 *    the operation (topic, key, payload template, headers) in the preset.
 *  - Opening a preset: the item seeds the draft before the panel mounts, and
 *    the panel reads it when it initialises for that connection.
 *  - Restart: each protocol's store writes the draft with its connection
 *    ({@link composerRow}) and hands it back on load ({@link restoreComposers}),
 *    as an HTTP tab keeps its body. Without it, a Save after a restart would
 *    write an empty message over the saved one.
 *
 * Values are stored unresolved (`{{var}}` intact) — resolution happens at send
 * time. Typed credentials (below) stay in memory only.
 */

import { z } from 'zod';
import type {
  KafkaPresetPayloadMode,
  KeyValue,
  MqttPresetQoS,
  WebSocketPresetFormat,
} from '@/types';

export interface KafkaProduceDraft {
  key: string;
  keyEncoding: KafkaPresetPayloadMode;
  value: string;
  valueEncoding: KafkaPresetPayloadMode;
  headers: KeyValue[];
  /** Raw partition text as typed; empty = broker-assigned. */
  partition: string;
}

export interface MqttComposerDraft {
  pubTopic: string;
  pubPayload: string;
  pubQos: MqttPresetQoS;
  pubRetain: boolean;
  subTopic: string;
  subQos: MqttPresetQoS;
}

export interface WebSocketComposerDraft {
  body: string;
  format: WebSocketPresetFormat;
}

export interface SocketIoComposerDraft {
  eventName: string;
  /** Raw JSON args text as typed. */
  args: string;
  ack: boolean;
}

/** Typed-but-unstored Kafka connection-form credentials, kept across tab switches. */
export interface KafkaFormDraft {
  saslPassword: string;
  tlsPassphrase: string;
  registryPassword: string;
  registryToken: string;
  broker: string;
  secrets: Partial<Record<'oauthClientSecret' | 'awsSecretAccessKey' | 'awsSessionToken', string>>;
}

const kafkaFormDrafts = new Map<string, KafkaFormDraft>();

export function getKafkaFormDraft(connectionId: string | null): KafkaFormDraft | undefined {
  return connectionId ? kafkaFormDrafts.get(connectionId) : undefined;
}

export function setKafkaFormDraft(connectionId: string, draft: KafkaFormDraft): void {
  kafkaFormDrafts.set(connectionId, draft);
}

interface DraftKinds {
  kafka: KafkaProduceDraft;
  mqtt: MqttComposerDraft;
  websocket: WebSocketComposerDraft;
  socketio: SocketIoComposerDraft;
}
export type ComposerProtocol = keyof DraftKinds;

const payloadMode = z.enum(['utf8', 'base64', 'json']);
const qos = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const schemas: { [P in ComposerProtocol]: z.ZodType<DraftKinds[P]> } = {
  kafka: z.object({
    key: z.string(),
    keyEncoding: payloadMode,
    value: z.string(),
    valueEncoding: payloadMode,
    headers: z.array(
      z.looseObject({
        id: z.string(),
        key: z.string(),
        value: z.string(),
        enabled: z.boolean(),
      })
    ),
    partition: z.string(),
  }),
  mqtt: z.object({
    pubTopic: z.string(),
    pubPayload: z.string(),
    pubQos: qos,
    pubRetain: z.boolean(),
    subTopic: z.string(),
    subQos: qos,
  }),
  websocket: z.object({ body: z.string(), format: z.enum(['text', 'json', 'hex']) }),
  socketio: z.object({ eventName: z.string(), args: z.string(), ack: z.boolean() }),
};

const drafts: { [P in ComposerProtocol]: Map<string, DraftKinds[P]> } = {
  kafka: new Map(),
  mqtt: new Map(),
  websocket: new Map(),
  socketio: new Map(),
};
const writers = new Map<ComposerProtocol, () => void>();

function setDraft<P extends ComposerProtocol>(protocol: P, id: string, draft: DraftKinds[P]) {
  const before = drafts[protocol].get(id);
  drafts[protocol].set(id, draft);
  if (JSON.stringify(before) !== JSON.stringify(draft)) writers.get(protocol)?.();
}

/** Called by a protocol's store: `write` saves the store's row when a draft changed. */
export function persistComposers(protocol: ComposerProtocol, write: () => void): void {
  writers.set(protocol, write);
}

/** The draft as a field of its connection's persisted row. */
export function composerRow(protocol: ComposerProtocol, connectionId: string) {
  const composer = drafts[protocol].get(connectionId);
  return composer ? { composer } : {};
}

/** A store's `merge`: its persisted row over the defaults, drafts taken out. */
export const mergeComposers =
  (protocol: ComposerProtocol) =>
  <S extends object>(row: unknown, current: S): S => ({
    ...current,
    ...restoreComposers(protocol, row as Partial<S> | undefined),
  });

/**
 * Take the drafts out of a persisted `{ connections }` row. A malformed one is dropped, and one already typed here is kept.
 */
export function restoreComposers<S>(protocol: ComposerProtocol, persisted: S): S {
  const connections = (persisted as { connections?: unknown } | undefined)?.connections;
  if (!connections || typeof connections !== 'object') return persisted;
  const map: Map<string, unknown> = drafts[protocol];
  const rest = Object.entries(connections as Record<string, unknown>).map(([id, row]) => {
    if (!row || typeof row !== 'object' || !('composer' in row)) return [id, row];
    const { composer, ...connection } = row;
    const parsed = schemas[protocol].safeParse(composer);
    if (parsed.success && !map.has(id)) map.set(id, parsed.data);
    return [id, connection];
  });
  return { ...persisted, connections: Object.fromEntries(rest) };
}

export function getWebSocketComposerDraft(
  connectionId: string | null
): WebSocketComposerDraft | undefined {
  return connectionId ? drafts.websocket.get(connectionId) : undefined;
}

export function setWebSocketComposerDraft(connectionId: string, draft: WebSocketComposerDraft) {
  setDraft('websocket', connectionId, draft);
}

export function getSocketIoComposerDraft(
  connectionId: string | null
): SocketIoComposerDraft | undefined {
  return connectionId ? drafts.socketio.get(connectionId) : undefined;
}

export function setSocketIoComposerDraft(connectionId: string, draft: SocketIoComposerDraft) {
  setDraft('socketio', connectionId, draft);
}

export function getKafkaProduceDraft(connectionId: string | null): KafkaProduceDraft | undefined {
  return connectionId ? drafts.kafka.get(connectionId) : undefined;
}

export function setKafkaProduceDraft(connectionId: string, draft: KafkaProduceDraft): void {
  setDraft('kafka', connectionId, draft);
}

export function getMqttComposerDraft(connectionId: string | null): MqttComposerDraft | undefined {
  return connectionId ? drafts.mqtt.get(connectionId) : undefined;
}

export function setMqttComposerDraft(connectionId: string, draft: MqttComposerDraft): void {
  setDraft('mqtt', connectionId, draft);
}

/**
 * Credentials typed into a connection form but not yet stored (they move to
 * secure storage on Connect). Kept in memory only — never persisted — so Save
 * to Collection before connecting can still hand them to the preset's secure
 * storage scope. Keyed by the protocol's secure-storage key for the field.
 */
const pendingSecrets = new Map<string, string>();

export function setPendingSecret(storageKey: string, value: string): void {
  if (value) pendingSecrets.set(storageKey, value);
  else pendingSecrets.delete(storageKey);
}

export function getPendingSecret(storageKey: string): string | undefined {
  return pendingSecrets.get(storageKey);
}

/**
 * Drop a connection's pending (typed, unconnected) credentials. Called when its
 * form stops showing them (switch / unmount), so a later save can never store a
 * credential the user no longer sees.
 */
export function clearPendingSecrets(connectionId: string): void {
  for (const key of pendingSecrets.keys()) {
    if (key.includes(`:${connectionId}:`)) pendingSecrets.delete(key);
  }
}

/** Drop every draft and pending credential of a removed connection. */
export function clearComposerDrafts(connectionId: string): void {
  for (const map of Object.values(drafts)) map.delete(connectionId);
  kafkaFormDrafts.delete(connectionId);
  clearPendingSecrets(connectionId);
}
