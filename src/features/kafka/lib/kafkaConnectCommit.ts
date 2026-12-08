import { type KafkaSecretField, kafkaSecretKey } from '@/features/kafka/lib/kafkaManager';
import { kafkaSaslHandleIds } from '@/features/kafka/lib/kafkaSaslSecrets';
import { reapKafkaConnectionSecrets } from '@/features/kafka/lib/kafkaSecretReaper';
import {
  isKafkaPasswordSasl,
  isKafkaStaticOAuthSasl,
  KAFKA_SECRET_SENTINEL,
  type KafkaAuth,
  type KafkaConnection,
  type KafkaRegistry,
  type KafkaSasl,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import { putBrokerSecret, removeBrokerSecret } from '@/lib/shared/broker-secrets';
import { getElectronAPI } from '@/lib/shared/platform';

interface SaslEdit {
  apply: (sasl: KafkaSasl) => KafkaSasl | null;
  abandon: (current: KafkaSasl | undefined) => void;
}

export interface KafkaConnectCommitDeps {
  id: string;
  name: string;
  reportError: (connectionId: string, message: string) => void;
  updateAuth: (id: string, auth: KafkaAuth) => void;
  updateConnection: (id: string, patch: { registry: KafkaRegistry }) => void;
}

/**
 * The secret-commit queue behind Kafka Connect. Typed credentials go into
 * main-process handles (SEC-K3); each stored secret queues an edit that is
 * applied to the connection *current at commit time* (the render-time snapshot
 * may be stale after the awaits), so fields edited meanwhile survive. An edit
 * whose SASL block no longer fits (mechanism switched meanwhile) is abandoned
 * and its just-stored secret deleted; if the connection was removed (tab
 * closed), every handle stored so far is reaped.
 */
export function createKafkaConnectCommit({
  id,
  name,
  reportError,
  updateAuth,
  updateConnection,
}: KafkaConnectCommitDeps) {
  const latest = (): KafkaConnection | undefined => useKafkaStore.getState().connections[id];
  const saslEdits: SaslEdit[] = [];
  const registryEdits: Array<(registry: KafkaRegistry) => KafkaRegistry> = [];
  let storedSasl: KafkaSasl | undefined;
  let tlsStored = false;

  const dropSentinelSecret = (field: KafkaSecretField) => () =>
    void removeBrokerSecret(kafkaSecretKey(id, field)).catch(() => undefined);

  return {
    latest,

    /** True (and reaps the stored handles) when the connection is gone. */
    abortIfRemoved(): boolean {
      if (latest()) return false;
      reapKafkaConnectionSecrets(id, storedSasl);
      return true;
    },

    /** Store one typed secret under its sentinel key; reports and returns false on failure. */
    async storeSecret(field: KafkaSecretField, value: string, what: string): Promise<boolean> {
      try {
        await putBrokerSecret(kafkaSecretKey(id, field), value, `Kafka ${name} / ${what}`);
        return true;
      } catch (err) {
        reportError(id, err instanceof Error ? err.message : 'Failed to store Kafka credentials');
        return false;
      }
    },

    /** Queue the sentinel for a stored static OAuth token or SASL password. */
    queueSaslSentinel(field: 'oauth-token' | 'sasl-password'): void {
      saslEdits.push(
        field === 'oauth-token'
          ? {
              apply: (sasl) =>
                isKafkaStaticOAuthSasl(sasl) ? { ...sasl, token: KAFKA_SECRET_SENTINEL } : null,
              abandon: dropSentinelSecret('oauth-token'),
            }
          : {
              apply: (sasl) =>
                isKafkaPasswordSasl(sasl) ? { ...sasl, password: KAFKA_SECRET_SENTINEL } : null,
              abandon: dropSentinelSecret('sasl-password'),
            }
      );
    },

    /** Record the handles `persistKafkaSaslSecrets` stored (`before` → `stored`). */
    setStoredSasl(stored: KafkaSasl): void {
      storedSasl = stored;
    },

    /** Queue re-applying the handles `persistKafkaSaslSecrets` stored. */
    queueStoredSaslHandles(before: KafkaSasl, stored: KafkaSasl): void {
      saslEdits.push({
        apply: mergeStoredSaslHandles(before, stored),
        abandon: (current) => {
          const keep = new Set(kafkaSaslHandleIds(current));
          const api = getElectronAPI();
          for (const handleId of kafkaSaslHandleIds(stored)) {
            if (!keep.has(handleId)) void api?.secrets?.delete(handleId)?.catch(() => undefined);
          }
        },
      });
    },

    markTlsStored(): void {
      tlsStored = true;
    },

    commitAuth(): void {
      const current = latest();
      if (!current) return;
      let auth = current.auth;
      let sasl = auth.sasl;
      for (const edit of saslEdits) {
        const next = sasl ? edit.apply(sasl) : null;
        if (next) sasl = next;
        else edit.abandon(sasl);
      }
      if (sasl !== auth.sasl) auth = { ...auth, sasl };
      if (tlsStored) {
        auth = { ...auth, tls: { ...(auth.tls ?? {}), passphrase: KAFKA_SECRET_SENTINEL } };
      }
      if (auth !== current.auth) updateAuth(id, auth);
    },

    /** Queue a registry edit and commit every queued one onto the current registry. */
    commitRegistryEdit(edit: (registry: KafkaRegistry) => KafkaRegistry): void {
      registryEdits.push(edit);
      const current = latest()?.registry;
      if (!current) return;
      updateConnection(id, {
        registry: registryEdits.reduce((registry, queued) => queued(registry), current),
      });
    },
  };
}

/**
 * Re-apply the handle refs `persistKafkaSaslSecrets` stored (OAuth client
 * secret, AWS keys) onto whatever SASL block is current at commit time — only
 * when it is still the same mechanism/mode, so a switch made meanwhile wins
 * (null: the stored handles are abandoned and the caller deletes them).
 */
function mergeStoredSaslHandles(
  before: KafkaSasl,
  after: KafkaSasl
): (sasl: KafkaSasl) => KafkaSasl | null {
  const prev = before as Record<string, unknown>;
  const next = after as Record<string, unknown>;
  const changed = Object.keys(next).filter((key) => next[key] !== prev[key]);
  const mode = (sasl: KafkaSasl) => (sasl as { mode?: unknown }).mode;
  return (sasl) => {
    if (sasl.mechanism !== after.mechanism || mode(sasl) !== mode(after)) return null;
    const merged: Record<string, unknown> = { ...sasl };
    for (const key of changed) merged[key] = next[key];
    return merged as KafkaSasl;
  };
}
