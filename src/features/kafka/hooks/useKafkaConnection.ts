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
import { putBrokerSecret } from '@/lib/shared/broker-secrets';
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
    // Typed credentials go into main-process handles (SEC-K3) and every write
    // is awaited, so the connect below always finds them.
    const label = (what: string) => `Kafka ${connection.name} / ${what}`;
    const store = async (
      field: KafkaSecretField,
      value: string,
      what: string
    ): Promise<boolean> => {
      try {
        await putBrokerSecret(kafkaSecretKey(connection.id, field), value, label(what));
        return true;
      } catch (err) {
        reportSystemError(
          connection.id,
          err instanceof Error ? err.message : 'Failed to store Kafka credentials'
        );
        return false;
      }
    };
    let nextAuth = connection.auth;
    const currentSasl = nextAuth.sasl;
    if (saslPasswordDraft && isKafkaStaticOAuthSasl(currentSasl)) {
      if (!(await store('oauth-token', saslPasswordDraft, 'OAuth token'))) return;
      nextAuth = { ...nextAuth, sasl: { ...currentSasl, token: KAFKA_SECRET_SENTINEL } };
      setSaslPasswordDraft('');
    } else if (saslPasswordDraft && isKafkaPasswordSasl(currentSasl)) {
      if (!(await store('sasl-password', saslPasswordDraft, 'SASL password'))) return;
      nextAuth = { ...nextAuth, sasl: { ...currentSasl, password: KAFKA_SECRET_SENTINEL } };
      setSaslPasswordDraft('');
    }
    if (nextAuth.sasl) {
      try {
        const sasl = await persistKafkaSaslSecrets(
          nextAuth.sasl,
          secretDrafts,
          connection.name,
          getElectronAPI()?.secrets?.store
        );
        if (sasl !== nextAuth.sasl) {
          nextAuth = { ...nextAuth, sasl };
          setSecretDrafts({});
        }
      } catch (err) {
        reportSystemError(
          connection.id,
          err instanceof Error ? err.message : 'Failed to store Kafka credentials'
        );
        return;
      }
    }
    if (tlsPassphraseDraft) {
      if (!(await store('tls-passphrase', tlsPassphraseDraft, 'TLS key passphrase'))) {
        if (nextAuth !== connection.auth) updateAuth(connection.id, nextAuth);
        return;
      }
      nextAuth = {
        ...nextAuth,
        tls: { ...(nextAuth.tls ?? {}), passphrase: KAFKA_SECRET_SENTINEL },
      };
      setTlsPassphraseDraft('');
    }
    if (nextAuth !== connection.auth) updateAuth(connection.id, nextAuth);

    let nextRegistry = connection.registry;
    if (nextRegistry && registryPasswordDraft) {
      if (!(await store('registry-password', registryPasswordDraft, 'Schema Registry password'))) {
        return;
      }
      nextRegistry = {
        ...nextRegistry,
        auth: { ...(nextRegistry.auth ?? {}), password: KAFKA_SECRET_SENTINEL },
      };
      setRegistryPasswordDraft('');
      updateConnection(connection.id, { registry: nextRegistry });
    }
    if (nextRegistry && registryTokenDraft) {
      // Typed bearer tokens follow the same handle + sentinel path.
      if (!(await store('registry-token', registryTokenDraft, 'Schema Registry token'))) return;
      nextRegistry = { ...nextRegistry, bearerToken: KAFKA_SECRET_SENTINEL };
      setRegistryTokenDraft('');
      updateConnection(connection.id, { registry: nextRegistry });
    }

    // Brokers may hold {{var}} tokens (e.g. from a collection preset, #984);
    // resolve them at connect time — the stored list stays unresolved.
    const brokers = resolveKafkaList(connection.bootstrapBrokers);
    warnUnresolved(connection.id, '', brokers.unresolved);
    await kafkaManager.connect({
      ...connection,
      bootstrapBrokers: brokers.values,
      auth: nextAuth,
      registry: nextRegistry,
    });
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
