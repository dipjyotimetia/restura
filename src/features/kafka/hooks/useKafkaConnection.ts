import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { createKafkaConnectCommit } from '@/features/kafka/lib/kafkaConnectCommit';
import { kafkaManager, kafkaSecretKey } from '@/features/kafka/lib/kafkaManager';
import {
  type KafkaHandleSecretDrafts,
  type KafkaHandleSecretField,
  kafkaSaslHandleIds,
  kafkaSaslPreflightError,
  persistKafkaSaslSecrets,
} from '@/features/kafka/lib/kafkaSaslSecrets';
import { resolveKafkaConnectFields, warnUnresolved } from '@/features/kafka/lib/kafkaVariables';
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
import { hasCapability } from '@/lib/shared/capabilityHere';
import { getElectronAPI } from '@/lib/shared/platform';
import {
  clearPendingSecrets,
  getKafkaFormDraft,
  type KafkaFormDraft,
  setKafkaFormDraft,
  setPendingSecret,
} from '@/lib/shared/streaming/composerDrafts';
import { getActiveStreamingVariableScope } from '@/lib/shared/streaming/messageVariables';
import { useActiveTabId } from '@/store/selectors';

/**
 * Owns the active Kafka connection's desktop lifecycle and sensitive
 * configuration drafts. The rendered form stays separate so the client can
 * focus on messages, producing, consuming, and administration.
 */
export function useKafkaConnection() {
  const isDesktop = hasCapability('kafka.basic');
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
  /** The connection whose drafts the form state holds; null once unmounted. */
  const draftsShownFor = useRef<string | null>(null);
  useEffect(() => {
    draftsShownFor.current = activeConnectionId;
    const restored = getKafkaFormDraft(activeConnectionId);
    setSaslPasswordDraft(restored?.saslPassword ?? '');
    setTlsPassphraseDraft(restored?.tlsPassphrase ?? '');
    setRegistryPasswordDraft(restored?.registryPassword ?? '');
    setRegistryTokenDraft(restored?.registryToken ?? '');
    setBrokerDraft(restored?.broker ?? '');
    setSecretDrafts(restored?.secrets ?? {});
    const leaving = activeConnectionId;
    return () => {
      draftsShownFor.current = null;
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

  /** Move the typed broker into the list; returns the brokers the connection now has. */
  const addBroker = (): string[] => {
    const brokers = connection?.bootstrapBrokers ?? [];
    const typed = brokerDraft.trim();
    if (!connection || !typed) return brokers;
    setBrokerDraft('');
    if (brokers.includes(typed)) return brokers;
    const bootstrapBrokers = [...brokers, typed];
    updateConnection(connection.id, { bootstrapBrokers });
    return bootstrapBrokers;
  };

  const connect = async (): Promise<void> => {
    if (!connection) return;
    // A broker typed but not added with Enter / Add is still meant to be used.
    const bootstrapBrokers = addBroker();
    // Pin the `{{var}}` scope now, while this connection's tab is active: the
    // secret writes below are awaited, and a tab switch meanwhile must not
    // resolve the brokers from another collection's variables.
    const scope = getActiveStreamingVariableScope();
    const preflight = kafkaSaslPreflightError(
      connection.auth.sasl,
      connection.auth.securityProtocol,
      bootstrapBrokers
    );
    if (preflight) {
      reportSystemError(connection.id, preflight);
      return;
    }
    const id = connection.id;
    // `connection` is a render-time snapshot; the commit queue merges every
    // write after an await over the store's current copy (and reaps stored
    // handles if the connection was removed meanwhile).
    const commit = createKafkaConnectCommit({
      id,
      name: connection.name,
      reportError: reportSystemError,
      updateAuth,
      updateConnection,
    });

    // A tab switch during an awaited write leaves the form showing another
    // connection's drafts: drop the stored one from this connection's parked copy.
    const dropStoredDraft = (stored: Partial<KafkaFormDraft>, clearForm: () => void): void => {
      if (draftsShownFor.current === id) {
        clearForm();
        return;
      }
      const parked = getKafkaFormDraft(id);
      if (parked) setKafkaFormDraft(id, { ...parked, ...stored });
    };

    const currentSasl = connection.auth.sasl;
    if (saslPasswordDraft && isKafkaStaticOAuthSasl(currentSasl)) {
      if (!(await commit.storeSecret('oauth-token', saslPasswordDraft, 'OAuth token'))) return;
      if (commit.abortIfRemoved()) return;
      commit.queueSaslSentinel('oauth-token');
      dropStoredDraft({ saslPassword: '' }, () => setSaslPasswordDraft(''));
    } else if (saslPasswordDraft && isKafkaPasswordSasl(currentSasl)) {
      if (!(await commit.storeSecret('sasl-password', saslPasswordDraft, 'SASL password'))) return;
      if (commit.abortIfRemoved()) return;
      commit.queueSaslSentinel('sasl-password');
      dropStoredDraft({ saslPassword: '' }, () => setSaslPasswordDraft(''));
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
          commit.setStoredSasl(sasl);
          if (commit.abortIfRemoved()) return;
          commit.queueStoredSaslHandles(currentSasl, sasl);
          dropStoredDraft({ secrets: {} }, () => setSecretDrafts({}));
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
      if (!(await commit.storeSecret('tls-passphrase', tlsPassphraseDraft, 'TLS key passphrase'))) {
        commit.commitAuth();
        return;
      }
      if (commit.abortIfRemoved()) return;
      commit.markTlsStored();
      dropStoredDraft({ tlsPassphrase: '' }, () => setTlsPassphraseDraft(''));
    }
    commit.commitAuth();

    if (connection.registry && registryPasswordDraft) {
      const what = 'Schema Registry password';
      if (!(await commit.storeSecret('registry-password', registryPasswordDraft, what))) return;
      if (commit.abortIfRemoved()) return;
      dropStoredDraft({ registryPassword: '' }, () => setRegistryPasswordDraft(''));
      commit.commitRegistryEdit((registry) => ({
        ...registry,
        auth: { ...(registry.auth ?? {}), password: KAFKA_SECRET_SENTINEL },
      }));
    }
    if (connection.registry && registryTokenDraft) {
      // Typed bearer tokens follow the same handle + sentinel path.
      const what = 'Schema Registry token';
      if (!(await commit.storeSecret('registry-token', registryTokenDraft, what))) return;
      if (commit.abortIfRemoved()) return;
      dropStoredDraft({ registryToken: '' }, () => setRegistryTokenDraft(''));
      commit.commitRegistryEdit((registry) => ({
        ...registry,
        bearerToken: KAFKA_SECRET_SENTINEL,
      }));
    }

    const fresh = commit.latest();
    if (!fresh) {
      commit.abortIfRemoved();
      return;
    }
    // Brokers and the SASL username may hold {{var}} tokens (e.g. from a
    // collection preset, #984, #890); resolve them at connect time, in the scope
    // pinned above — the stored connection stays unresolved.
    const resolved = resolveKafkaConnectFields(fresh, scope);
    if (resolved.refusal) {
      const error = `Not connected: ${resolved.refusal}`;
      useKafkaStore
        .getState()
        .addMessage(id, { direction: 'system', topic: '', value: error, error });
      return;
    }
    warnUnresolved(id, '', resolved.unresolved);
    // Desktop secret tokens stay in the fields; main resolves them (#890).
    if (resolved.secretVariables) {
      await kafkaManager.connect(resolved.connection, resolved.secretVariables);
    } else {
      await kafkaManager.connect(resolved.connection);
    }
  };

  const disconnect = async (): Promise<void> => {
    if (connection) await kafkaManager.disconnect(connection.id);
  };

  const patchRegistry = (patch: Partial<KafkaRegistry>): void => {
    if (connection?.registry) {
      updateConnection(connection.id, { registry: { ...connection.registry, ...patch } });
    }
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
        { name: 'PEM or KEY', extensions: ['pem', 'crt', 'cer', 'key'] },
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
    activeTabId,
    activeConnectionId,
    connection,
    ensureConnectionForTab,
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
