/**
 * Kafka connection ⇄ collection preset (#984).
 *
 * `kafkaPresetFromConnection` snapshots a live panel connection (plus its
 * produce draft) into a secret-free `KafkaRequest`; `applyKafkaPreset` seeds a
 * fresh tab connection from one. Credentials never enter the preset: they are
 * copied between broker-secret handle scopes instead — the live connection's
 * scope (`kafka:<connectionId>:<field>`) and the preset's own scope
 * (`kafka:preset-<requestId>:<field>`). Copies happen in main (SEC-K3); the
 * renderer never reads a stored credential back.
 */

import { v4 as uuidv4 } from 'uuid';
import { type KafkaSecretField, kafkaSecretKey } from '@/features/kafka/lib/kafkaSecretKeys';
import {
  isKafkaPasswordSasl,
  isKafkaStaticOAuthSasl,
  KAFKA_SECRET_SENTINEL,
  type KafkaAuth,
  type KafkaConnection,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import {
  copyBrokerSecret,
  ensureBrokerSecret,
  putBrokerSecret,
  removeBrokerSecret,
} from '@/lib/shared/broker-secrets';
import {
  getKafkaProduceDraft,
  getPendingSecret,
  type KafkaProduceDraft,
  setKafkaProduceDraft,
} from '@/lib/shared/streaming/composerDrafts';
import { linkedPreset } from '@/lib/shared/streaming/linkedPreset';
import type { KafkaPresetConnection, KafkaRequest } from '@/types';

const SECRET_FIELDS: readonly KafkaSecretField[] = [
  'sasl-password',
  'oauth-token',
  'tls-passphrase',
  'registry-password',
  'registry-token',
];

/** Secure-storage scope that holds a saved preset's credentials. */
export function kafkaPresetSecretScope(requestId: string): string {
  return `preset-${requestId}`;
}

const EMPTY_DRAFT: KafkaProduceDraft = {
  key: '',
  keyEncoding: 'utf8',
  value: '',
  valueEncoding: 'utf8',
  headers: [],
  partition: '',
};

function presetConnection(conn: KafkaConnection): KafkaPresetConnection {
  const { auth } = conn;
  const out: KafkaPresetConnection = {
    bootstrapBrokers: [...conn.bootstrapBrokers],
    clientId: conn.clientId,
    securityProtocol: auth.securityProtocol,
    acks: conn.acks,
    compression: conn.compression,
    idempotent: conn.idempotent,
  };
  // Only password and static-token SASL fit a preset. OAuth client-credentials,
  // AWS MSK IAM and GSSAPI are SecretRef/profile-backed and are re-entered on open.
  // Likewise a Schema Registry bearer token held as a keychain handle / external
  // ref is not copied (only inline strings are); the registry authType is kept so
  // Connect reports "Missing Schema Registry bearer token" rather than a 401.
  if (isKafkaStaticOAuthSasl(auth.sasl)) {
    out.sasl = {
      mechanism: 'OAUTHBEARER',
      ...(auth.sasl.extensions ? { extensions: { ...auth.sasl.extensions } } : {}),
    };
  } else if (isKafkaPasswordSasl(auth.sasl)) {
    out.sasl = { mechanism: auth.sasl.mechanism, username: auth.sasl.username };
  }
  if (auth.tls) {
    const { caPath, certPath, keyPath, rejectUnauthorized } = auth.tls;
    out.tls = {
      ...(caPath !== undefined ? { caPath } : {}),
      ...(certPath !== undefined ? { certPath } : {}),
      ...(keyPath !== undefined ? { keyPath } : {}),
      ...(rejectUnauthorized !== undefined ? { rejectUnauthorized } : {}),
    };
  }
  if (conn.registry) {
    out.registry = {
      url: conn.registry.url,
      ...(conn.registry.authType ? { authType: conn.registry.authType } : {}),
      ...(conn.registry.auth?.username !== undefined
        ? { username: conn.registry.auth.username }
        : {}),
    };
  }
  if (conn.transactionalId) out.transactionalId = conn.transactionalId;
  return out;
}

function draftFromPreset({ produce }: KafkaRequest): KafkaProduceDraft {
  return {
    key: produce.key,
    keyEncoding: produce.keyEncoding,
    value: produce.value,
    valueEncoding: produce.valueEncoding,
    headers: produce.headers.map((h) => ({ ...h })),
    partition: produce.partition !== undefined ? String(produce.partition) : '',
  };
}

/** The connection's produce draft, else that of the item its tab was opened from. */
export function kafkaDraftOf(connectionId: string | null): KafkaProduceDraft | undefined {
  const draft = getKafkaProduceDraft(connectionId);
  if (draft) return draft;
  const { connectionByTabId } = useKafkaStore.getState();
  const saved = linkedPreset('kafka', connectionByTabId, connectionId);
  return saved && draftFromPreset(saved);
}

/** Snapshot a live connection + its produce draft into a secret-free preset. */
export function kafkaPresetFromConnection(
  conn: KafkaConnection,
  name: string,
  id: string = uuidv4()
): KafkaRequest {
  const draft = kafkaDraftOf(conn.id) ?? EMPTY_DRAFT;
  const partition = draft.partition.trim() ? Number(draft.partition) : undefined;
  return {
    id,
    name,
    type: 'kafka',
    connection: presetConnection(conn),
    produce: {
      topic: conn.defaultTopic,
      key: draft.key,
      keyEncoding: draft.keyEncoding,
      value: draft.value,
      valueEncoding: draft.valueEncoding,
      headers: draft.headers.map((h) => ({ ...h })),
      ...(partition !== undefined && Number.isSafeInteger(partition) && partition >= 0
        ? { partition }
        : {}),
    },
    consume: {
      groupId: conn.consumer.groupId,
      topics: [...conn.consumer.topics],
      // 'last-n' is a browse-only start; presets carry the closest group-safe mode.
      mode: conn.consumer.mode === 'last-n' ? 'latest' : conn.consumer.mode,
    },
    ...(conn.messageAssertion ? { messageAssertion: { ...conn.messageAssertion } } : {}),
  };
}

function presetAuth(c: KafkaPresetConnection): KafkaAuth {
  const auth: KafkaAuth = { securityProtocol: c.securityProtocol };
  if (c.sasl) {
    auth.sasl =
      c.sasl.mechanism === 'OAUTHBEARER'
        ? {
            mechanism: 'OAUTHBEARER',
            token: '',
            ...(c.sasl.extensions ? { extensions: { ...c.sasl.extensions } } : {}),
          }
        : { mechanism: c.sasl.mechanism, username: c.sasl.username ?? '', password: '' };
  }
  if (c.tls) auth.tls = { ...c.tls };
  return auth;
}

/** Seed connection `connectionId` (a fresh tab connection) from a preset. */
export function applyKafkaPreset(connectionId: string, preset: KafkaRequest): void {
  const store = useKafkaStore.getState();
  const c = preset.connection;
  store.updateConnection(connectionId, {
    name: preset.name,
    clientId: c.clientId || `restura-${connectionId.slice(0, 8)}`,
    bootstrapBrokers: [...c.bootstrapBrokers],
    defaultTopic: preset.produce.topic,
    acks: c.acks,
    compression: c.compression,
    idempotent: c.idempotent,
    transactionalId: c.transactionalId,
    registry: c.registry
      ? {
          url: c.registry.url,
          ...(c.registry.authType ? { authType: c.registry.authType } : {}),
          ...(c.registry.username !== undefined ? { auth: { username: c.registry.username } } : {}),
        }
      : undefined,
    ...(preset.messageAssertion ? { messageAssertion: { ...preset.messageAssertion } } : {}),
  });
  store.updateAuth(connectionId, presetAuth(c));
  store.updateConsumer(connectionId, {
    ...(preset.consume.groupId ? { groupId: preset.consume.groupId } : {}),
    topics: [...preset.consume.topics],
    mode: preset.consume.mode,
    fromBeginning: preset.consume.mode === 'earliest',
  });
  setKafkaProduceDraft(connectionId, draftFromPreset(preset));
}

/**
 * Which credential fields a preset has stored. Presence flags only — the
 * values stay in main-process handles.
 */
export type KafkaPresetSecrets = Partial<Record<KafkaSecretField, true>>;

const FIELD_LABELS: Record<KafkaSecretField, string> = {
  'sasl-password': 'SASL password',
  'oauth-token': 'OAuth token',
  'tls-passphrase': 'TLS key passphrase',
  'registry-password': 'Schema Registry password',
  'registry-token': 'Schema Registry token',
};

/**
 * Save side: copy the credentials a live connection holds into the preset's
 * scope — stored (sentinel) values are copied handle→handle in main,
 * credentials typed but not yet connected (pending drafts) and plaintext on
 * the field are written to the preset's handle. Fields the connection does not
 * hold are cleared from the preset scope so a re-save never keeps a stale secret.
 */
export async function storeKafkaPresetSecrets(
  conn: KafkaConnection,
  requestId: string
): Promise<void> {
  const target = kafkaPresetSecretScope(requestId);
  const sasl = conn.auth.sasl;
  const fieldValue: Record<KafkaSecretField, string | undefined> = {
    'sasl-password': isKafkaPasswordSasl(sasl) ? sasl.password : undefined,
    'oauth-token': isKafkaStaticOAuthSasl(sasl) ? sasl.token : undefined,
    'tls-passphrase': conn.auth.tls?.passphrase,
    'registry-password': conn.registry?.auth?.password,
    // Handles / external refs are references, not plaintext — only strings are stored.
    'registry-token':
      typeof conn.registry?.bearerToken === 'string' ? conn.registry.bearerToken : undefined,
  };
  for (const field of SECRET_FIELDS) {
    const from = kafkaSecretKey(conn.id, field);
    const to = kafkaSecretKey(target, field);
    const label = FIELD_LABELS[field];
    const pending = getPendingSecret(from);
    const value = fieldValue[field];
    if (pending) await putBrokerSecret(to, pending, label);
    else if (value === KAFKA_SECRET_SENTINEL) await copyBrokerSecret(from, to, label);
    else if (value) await putBrokerSecret(to, value, label);
    else await removeBrokerSecret(to);
  }
}

/** Which credentials are stored for a preset (absent fields omitted). */
export async function readKafkaPresetSecrets(requestId: string): Promise<KafkaPresetSecrets> {
  const scope = kafkaPresetSecretScope(requestId);
  const out: KafkaPresetSecrets = {};
  for (const field of SECRET_FIELDS) {
    if (await ensureBrokerSecret(kafkaSecretKey(scope, field), FIELD_LABELS[field])) {
      out[field] = true;
    }
  }
  return out;
}

/**
 * Copy a preset's stored credentials onto tab connection `connectionId` (in
 * main) and mark the copied fields with the sentinel so the manager sends the
 * connection's handle at connect.
 */
export async function applyKafkaPresetSecrets(
  requestId: string,
  connectionId: string,
  secrets: KafkaPresetSecrets
): Promise<void> {
  const scope = kafkaPresetSecretScope(requestId);
  const copied: KafkaPresetSecrets = {};
  for (const field of SECRET_FIELDS) {
    if (!secrets[field]) continue;
    const ok = await copyBrokerSecret(
      kafkaSecretKey(scope, field),
      kafkaSecretKey(connectionId, field),
      FIELD_LABELS[field]
    );
    if (ok) copied[field] = true;
  }
  if (Object.keys(copied).length === 0) return;
  const store = useKafkaStore.getState();
  const conn = store.connections[connectionId];
  if (!conn) return;
  const auth: KafkaAuth = { ...conn.auth };
  if (isKafkaStaticOAuthSasl(auth.sasl) && copied['oauth-token']) {
    auth.sasl = { ...auth.sasl, token: KAFKA_SECRET_SENTINEL };
  } else if (isKafkaPasswordSasl(auth.sasl) && copied['sasl-password']) {
    auth.sasl = { ...auth.sasl, password: KAFKA_SECRET_SENTINEL };
  }
  if (auth.tls && copied['tls-passphrase']) {
    auth.tls = { ...auth.tls, passphrase: KAFKA_SECRET_SENTINEL };
  }
  store.updateAuth(connectionId, auth);
  if (conn.registry && copied['registry-token']) {
    store.updateConnection(connectionId, {
      registry: { ...conn.registry, bearerToken: KAFKA_SECRET_SENTINEL },
    });
  } else if (conn.registry && copied['registry-password']) {
    store.updateConnection(connectionId, {
      registry: {
        ...conn.registry,
        auth: { ...(conn.registry.auth ?? {}), password: KAFKA_SECRET_SENTINEL },
      },
    });
  }
}

/** Open side: copy a preset's stored credentials onto the tab connection. */
export async function restoreKafkaPresetSecrets(
  requestId: string,
  connectionId: string
): Promise<void> {
  await applyKafkaPresetSecrets(requestId, connectionId, await readKafkaPresetSecrets(requestId));
}

/** Delete every credential stored for a preset (preset deleted). */
export async function reapKafkaPresetSecrets(requestId: string): Promise<void> {
  const scope = kafkaPresetSecretScope(requestId);
  await Promise.all(SECRET_FIELDS.map((field) => removeBrokerSecret(kafkaSecretKey(scope, field))));
}

/** Copy a preset's credentials to another preset id (duplicate), in main. */
export async function copyKafkaPresetSecrets(fromId: string, toId: string): Promise<void> {
  const from = kafkaPresetSecretScope(fromId);
  const to = kafkaPresetSecretScope(toId);
  for (const field of SECRET_FIELDS) {
    await copyBrokerSecret(
      kafkaSecretKey(from, field),
      kafkaSecretKey(to, field),
      FIELD_LABELS[field]
    );
  }
}
