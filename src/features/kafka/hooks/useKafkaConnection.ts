import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  type KafkaSecretField,
  kafkaManager,
  kafkaSecretKey,
} from '@/features/kafka/lib/kafkaManager';
import {
  type KafkaHandleSecretDrafts,
  type KafkaHandleSecretField,
  kafkaSaslHandleIds,
  kafkaSaslPreflightError,
  persistKafkaSaslSecrets,
} from '@/features/kafka/lib/kafkaSaslSecrets';
import { reapKafkaConnectionSecrets } from '@/features/kafka/lib/kafkaSecretReaper';
import { resolveKafkaList, warnUnresolved } from '@/features/kafka/lib/kafkaVariables';
import type {
  KafkaAuth,
  KafkaRegistry,
  KafkaSasl,
  KafkaSecurityProtocol,
} from '@/features/kafka/store/useKafkaStore';
import {
  isKafkaPasswordSasl,
  isKafkaStaticOAuthSasl,
  KAFKA_SECRET_SENTINEL,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import { putBrokerSecret, removeBrokerSecret } from '@/lib/shared/broker-secrets';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import {
  clearPendingSecrets,
  getKafkaFormDraft,
  type KafkaFormDraft,
  setKafkaFormDraft,
  setPendingSecret,
} from '@/lib/shared/streaming/composerDrafts';
import { useActiveTabId } from '@/store/selectors';

/**
 * Owns the active Kafka connection's desktop lifecycle and sensitive
 * configuration drafts. The rendered form stays separate so the client can
 * focus on messages, producing, consuming, and administration.
 */
export function useKafkaConnection() {
  const isDesktop = isElectron();
  const activeTabId = useActiveTabId();
  const connectionByTabId = useKafkaStore((state) => state.connectionByTabId);
  const activeConnectionId = activeTabId ? (connectionByTabId[activeTabId] ?? null) : null;
  const connection = useKafkaStore((state) =>
    activeConnectionId ? (state.connections[activeConnectionId] ?? null) : null
  );
  const { ensureConnectionForTab, removeConnection, updateConnection, updateAuth, updateConsumer } =
    useKafkaStore(
      useShallow((state) => ({
        ensureConnectionForTab: state.ensureConnectionForTab,
        removeConnection: state.removeConnection,
        updateConnection: state.updateConnection,
        updateAuth: state.updateAuth,
        updateConsumer: state.updateConsumer,
      }))
    );

  useEffect(() => {
    if (activeTabId && isDesktop) ensureConnectionForTab(activeTabId);
  }, [activeTabId, ensureConnectionForTab, isDesktop]);

  const [saslPasswordDraft, setSaslPasswordDraft] = useState('');
  const [tlsPassphraseDraft, setTlsPassphraseDraft] = useState('');
  const [registryPasswordDraft, setRegistryPasswordDraft] = useState('');
  const [registryTokenDraft, setRegistryTokenDraft] = useState('');
  const [brokerDraft, setBrokerDraft] = useState('');
  const [secretDrafts, setSecretDrafts] = useState<KafkaHandleSecretDrafts>({});
  const setSecretDraft = (field: KafkaHandleSecretField, value: string): void =>
    setSecretDrafts((current) => ({ ...current, [field]: value }));

  // Typed-but-unstored drafts survive tab switches: they are parked in memory
  // per connection when the form switches away and restored on return. They
  // are dropped with the connection (`clearComposerDrafts`).
  const latestDrafts = useRef<KafkaFormDraft>({
    saslPassword: '',
    tlsPassphrase: '',
    registryPassword: '',
    registryToken: '',
    broker: '',
    secrets: {},
  });
  latestDrafts.current = {
    saslPassword: saslPasswordDraft,
    tlsPassphrase: tlsPassphraseDraft,
    registryPassword: registryPasswordDraft,
    registryToken: registryTokenDraft,
    broker: brokerDraft,
    secrets: secretDrafts,
  };
  useEffect(() => {
    const restored = getKafkaFormDraft(activeConnectionId);
    setSaslPasswordDraft(restored?.saslPassword ?? '');
    setTlsPassphraseDraft(restored?.tlsPassphrase ?? '');
    setRegistryPasswordDraft(restored?.registryPassword ?? '');
    setRegistryTokenDraft(restored?.registryToken ?? '');
    setBrokerDraft(restored?.broker ?? '');
    setSecretDrafts(restored?.secrets ?? {});
    const leaving = activeConnectionId;
    return () => {
      // Never park drafts for a connection that was removed meanwhile.
      if (leaving && useKafkaStore.getState().connections[leaving]) {
        setKafkaFormDraft(leaving, latestDrafts.current);
      }
    };
  }, [activeConnectionId]);

  // Typed-but-not-yet-stored credentials, so Save to Collection before
  // Connect still captures them (in memory only, #984).
  const connectionId = connection?.id;
  const oauth = connection?.auth.sasl?.mechanism === 'OAUTHBEARER';
  const mirroredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!connectionId) return;
    // Skip the commit right after a switch: the drafts are the previous one's.
    if (mirroredFor.current !== connectionId) {
      mirroredFor.current = connectionId;
      return;
    }
    setPendingSecret(
      kafkaSecretKey(connectionId, oauth ? 'oauth-token' : 'sasl-password'),
      saslPasswordDraft
    );
    setPendingSecret(kafkaSecretKey(connectionId, oauth ? 'sasl-password' : 'oauth-token'), '');
    setPendingSecret(kafkaSecretKey(connectionId, 'tls-passphrase'), tlsPassphraseDraft);
    setPendingSecret(kafkaSecretKey(connectionId, 'registry-password'), registryPasswordDraft);
    setPendingSecret(kafkaSecretKey(connectionId, 'registry-token'), registryTokenDraft);
  }, [
    connectionId,
    oauth,
    saslPasswordDraft,
    tlsPassphraseDraft,
    registryPasswordDraft,
    registryTokenDraft,
  ]);
  // The drafts reset on a switch / unmount, so their pending copies go too.
  useEffect(() => {
    if (!connectionId) return;
    return () => clearPendingSecrets(connectionId);
  }, [connectionId]);

  const reportSystemError = (connectionId: string, msg: string): void => {
    useKafkaStore
      .getState()
      .addMessage(connectionId, { direction: 'system', topic: '', value: msg, error: msg });
  };

  /**
   * Replace the SASL block (mechanism / OAuth mode / AWS credential source
   * switch). Typed secret drafts are discarded so they can't leak into a
   * different field, handles the new block no longer references are deleted,
   * and AWS MSK IAM forces SASL_SSL.
   */
  const replaceSasl = (next: KafkaSasl): void => {
    if (!connection) return;
    const keep = new Set(kafkaSaslHandleIds(next));
    const api = getElectronAPI();
    for (const id of kafkaSaslHandleIds(connection.auth.sasl)) {
      if (!keep.has(id)) void api?.secrets?.delete(id)?.catch(() => undefined);
    }
    setSaslPasswordDraft('');
    setSecretDrafts({});
    const nextAuth: KafkaAuth =
      next.mechanism === 'AWS_MSK_IAM' && connection.auth.securityProtocol !== 'SASL_SSL'
        ? { securityProtocol: 'SASL_SSL', sasl: next, tls: connection.auth.tls ?? {} }
        : { ...connection.auth, sasl: next };
    updateAuth(connection.id, nextAuth);
  };

  const connect = async (): Promise<void> => {
    if (!connection) return;
    const preflight = kafkaSaslPreflightError(
      connection.auth.sasl,
      connection.auth.securityProtocol,
      connection.bootstrapBrokers
    );
    if (preflight) {
      reportSystemError(connection.id, preflight);
      return;
    }
    const id = connection.id;
    // `connection` is a render-time snapshot. Every write after an await is a
    // merge over the store's current copy, so fields edited while the secret
    // IPC calls are in flight survive; and if the connection was removed
    // meanwhile (tab closed), the handles stored here are reaped and no broker
    // connection is opened.
    const latest = () => useKafkaStore.getState().connections[id];
    // Each edit applies a stored secret to the SASL block current at commit
    // time; `apply` returns null when that block no longer fits (the user
    // switched mechanism meanwhile), and the just-stored secret is deleted.
    const saslEdits: Array<{
      apply: (sasl: KafkaSasl) => KafkaSasl | null;
      abandon: (current: KafkaSasl | undefined) => void;
    }> = [];
    const dropSentinelSecret = (field: KafkaSecretField) => () =>
      void removeBrokerSecret(kafkaSecretKey(id, field)).catch(() => undefined);
    let storedSasl: KafkaSasl | undefined;
    let tlsStored = false;
    const registryEdits: Array<(registry: KafkaRegistry) => KafkaRegistry> = [];
    const abortIfRemoved = (): boolean => {
      if (latest()) return false;
      reapKafkaConnectionSecrets(id, storedSasl);
      return true;
    };
    // Typed credentials go into main-process handles (SEC-K3) and every write
    // is awaited, so the connect below always finds them.
    const label = (what: string) => `Kafka ${connection.name} / ${what}`;
    const store = async (
      field: KafkaSecretField,
      value: string,
      what: string
    ): Promise<boolean> => {
      try {
        await putBrokerSecret(kafkaSecretKey(id, field), value, label(what));
        return true;
      } catch (err) {
        reportSystemError(
          id,
          err instanceof Error ? err.message : 'Failed to store Kafka credentials'
        );
        return false;
      }
    };
    const commitAuth = (): void => {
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
    };
    const commitRegistry = (): void => {
      const current = latest()?.registry;
      if (!current || registryEdits.length === 0) return;
      updateConnection(id, {
        registry: registryEdits.reduce((registry, edit) => edit(registry), current),
      });
    };

    const currentSasl = connection.auth.sasl;
    if (saslPasswordDraft && isKafkaStaticOAuthSasl(currentSasl)) {
      if (!(await store('oauth-token', saslPasswordDraft, 'OAuth token'))) return;
      if (abortIfRemoved()) return;
      saslEdits.push({
        apply: (sasl) =>
          isKafkaStaticOAuthSasl(sasl) ? { ...sasl, token: KAFKA_SECRET_SENTINEL } : null,
        abandon: dropSentinelSecret('oauth-token'),
      });
      setSaslPasswordDraft('');
    } else if (saslPasswordDraft && isKafkaPasswordSasl(currentSasl)) {
      if (!(await store('sasl-password', saslPasswordDraft, 'SASL password'))) return;
      if (abortIfRemoved()) return;
      saslEdits.push({
        apply: (sasl) =>
          isKafkaPasswordSasl(sasl) ? { ...sasl, password: KAFKA_SECRET_SENTINEL } : null,
        abandon: dropSentinelSecret('sasl-password'),
      });
      setSaslPasswordDraft('');
    }
    if (currentSasl) {
      try {
        const sasl = await persistKafkaSaslSecrets(
          currentSasl,
          secretDrafts,
          connection.name,
          getElectronAPI()?.secrets?.store
        );
        if (sasl !== currentSasl) {
          storedSasl = sasl;
          if (abortIfRemoved()) return;
          const stored = sasl;
          saslEdits.push({
            apply: mergeStoredSaslHandles(currentSasl, stored),
            abandon: (current) => {
              const keep = new Set(kafkaSaslHandleIds(current));
              const api = getElectronAPI();
              for (const handleId of kafkaSaslHandleIds(stored)) {
                if (!keep.has(handleId))
                  void api?.secrets?.delete(handleId)?.catch(() => undefined);
              }
            },
          });
          setSecretDrafts({});
        }
      } catch (err) {
        reportSystemError(
          id,
          err instanceof Error ? err.message : 'Failed to store Kafka credentials'
        );
        return;
      }
    }
    if (tlsPassphraseDraft) {
      if (!(await store('tls-passphrase', tlsPassphraseDraft, 'TLS key passphrase'))) {
        commitAuth();
        return;
      }
      if (abortIfRemoved()) return;
      tlsStored = true;
      setTlsPassphraseDraft('');
    }
    commitAuth();

    if (connection.registry && registryPasswordDraft) {
      if (!(await store('registry-password', registryPasswordDraft, 'Schema Registry password'))) {
        return;
      }
      if (abortIfRemoved()) return;
      registryEdits.push((registry) => ({
        ...registry,
        auth: { ...(registry.auth ?? {}), password: KAFKA_SECRET_SENTINEL },
      }));
      setRegistryPasswordDraft('');
      commitRegistry();
    }
    if (connection.registry && registryTokenDraft) {
      // Typed bearer tokens follow the same handle + sentinel path.
      if (!(await store('registry-token', registryTokenDraft, 'Schema Registry token'))) return;
      if (abortIfRemoved()) return;
      registryEdits.push((registry) => ({ ...registry, bearerToken: KAFKA_SECRET_SENTINEL }));
      setRegistryTokenDraft('');
      commitRegistry();
    }

    const fresh = latest();
    if (!fresh) {
      abortIfRemoved();
      return;
    }
    // Brokers may hold {{var}} tokens (e.g. from a collection preset, #984);
    // resolve them at connect time — the stored list stays unresolved.
    const brokers = resolveKafkaList(fresh.bootstrapBrokers);
    warnUnresolved(id, '', brokers.unresolved);
    await kafkaManager.connect({ ...fresh, bootstrapBrokers: brokers.values });
  };

  const disconnect = async (): Promise<void> => {
    if (connection) await kafkaManager.disconnect(connection.id);
  };

  const patchRegistry = (patch: Partial<KafkaRegistry>): void => {
    if (connection?.registry) {
      updateConnection(connection.id, { registry: { ...connection.registry, ...patch } });
    }
  };

  const addBroker = (): void => {
    if (!connection || !brokerDraft.trim()) return;
    updateConnection(connection.id, {
      bootstrapBrokers: [...connection.bootstrapBrokers, brokerDraft.trim()],
    });
    setBrokerDraft('');
  };

  const removeBroker = (index: number): void => {
    if (connection) {
      updateConnection(connection.id, {
        bootstrapBrokers: connection.bootstrapBrokers.filter((_, current) => current !== index),
      });
    }
  };

  const pickTlsFile = async (field: 'caPath' | 'certPath' | 'keyPath'): Promise<void> => {
    if (!connection) return;
    const api = getElectronAPI();
    if (!api) return;
    const result = await api.dialog.openFile({
      filters: [
        { name: 'PEM / KEY', extensions: ['pem', 'crt', 'cer', 'key'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return;
    updateAuth(connection.id, {
      ...connection.auth,
      tls: { ...(connection.auth.tls ?? {}), [field]: result.filePaths[0] },
    });
  };

  const setSecurityProtocol = (securityProtocol: KafkaSecurityProtocol): void => {
    if (!connection) return;
    const next: KafkaAuth = { securityProtocol };
    if (securityProtocol === 'SASL_PLAINTEXT' || securityProtocol === 'SASL_SSL') {
      next.sasl = connection.auth.sasl ?? { mechanism: 'PLAIN', username: '', password: '' };
    }
    if (securityProtocol === 'SASL_SSL' || securityProtocol === 'SSL') {
      next.tls = connection.auth.tls ?? {};
    }
    updateAuth(connection.id, next);
  };

  return {
    isDesktop,
    activeConnectionId,
    connection,
    removeConnection,
    updateConnection,
    updateAuth,
    updateConsumer,
    connect,
    disconnect,
    brokerDraft,
    setBrokerDraft,
    saslPasswordDraft,
    setSaslPasswordDraft,
    tlsPassphraseDraft,
    setTlsPassphraseDraft,
    registryPasswordDraft,
    setRegistryPasswordDraft,
    registryTokenDraft,
    setRegistryTokenDraft,
    secretDrafts,
    setSecretDraft,
    replaceSasl,
    patchRegistry,
    addBroker,
    removeBroker,
    pickTlsFile,
    setSecurityProtocol,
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

export type KafkaConnectionController = ReturnType<typeof useKafkaConnection>;
export type KafkaConnectionFormController = Pick<
  KafkaConnectionController,
  | 'updateConnection'
  | 'updateAuth'
  | 'brokerDraft'
  | 'setBrokerDraft'
  | 'saslPasswordDraft'
  | 'setSaslPasswordDraft'
  | 'tlsPassphraseDraft'
  | 'setTlsPassphraseDraft'
  | 'registryPasswordDraft'
  | 'setRegistryPasswordDraft'
  | 'registryTokenDraft'
  | 'setRegistryTokenDraft'
  | 'secretDrafts'
  | 'setSecretDraft'
  | 'replaceSasl'
  | 'patchRegistry'
  | 'addBroker'
  | 'removeBroker'
  | 'pickTlsFile'
  | 'setSecurityProtocol'
>;
