import {
  type ArazzoBrokerLogin,
  type ArazzoBrokerServer,
  type ArazzoBrokerTls,
  type ArazzoKafkaLoginMechanism,
  brokerLoginNeedsSecret,
  brokerLoginProblem,
  findBrokerLogin,
  isKafkaSaslMechanism,
} from '@shared/arazzo/broker-login';
import type { ArazzoMessageTarget, ArazzoSources } from '@shared/arazzo/sources';
import { copyBrokerSecret, putBrokerSecret, removeBrokerSecret } from '@/lib/shared/broker-secrets';
import type { ArazzoStoredBrokerLogin, ArazzoStoredDocument } from '@/store/useArazzoWorkflowStore';

/**
 * Desktop broker logins for Arazzo message steps. The password (or OAUTHBEARER
 * token) and the client key passphrase are written once into Electron main's
 * secret-handle store under keys derived from the document and server; the
 * renderer never reads them back. For a run, main copies them to the handles
 * bound to the run's short-lived Kafka / MQTT connection (the only handles the
 * broker handlers accept for that connection), and the copies are deleted
 * when the run ends.
 */
export function arazzoLoginStorageKey(documentId: string, loginKey: string): string {
  return `arazzo:${documentId}:${loginKey}:password`;
}

/** Main-side storage key of a login's client key passphrase. */
export function arazzoTlsPassphraseStorageKey(documentId: string, loginKey: string): string {
  return `arazzo:${documentId}:${loginKey}:tls-passphrase`;
}

/** What the Broker logins form holds for one server. */
export interface ArazzoLoginDraft {
  username: string;
  /** Kafka only. Empty: no SASL login (client certificate only). */
  mechanism?: string;
  /** Password or OAUTHBEARER token. Empty keeps the stored one. */
  password: string;
  region?: string;
  profile?: string;
  caPath?: string;
  certPath?: string;
  keyPath?: string;
  /** Client key passphrase. Empty keeps the stored one. */
  tlsPassphrase?: string;
}

function trimmed(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text ? text : undefined;
}

/**
 * The login a draft describes, with only the fields its mechanism uses: a user
 * name for PLAIN / SCRAM and MQTT, a region and profile for AWS MSK IAM.
 */
export function draftLogin(
  protocol: ArazzoBrokerServer['protocol'],
  draft: Omit<ArazzoLoginDraft, 'password' | 'tlsPassphrase'>
): ArazzoBrokerLogin {
  const mechanism = trimmed(draft.mechanism)?.toUpperCase();
  const username = protocol === 'mqtt' || (mechanism && isKafkaSaslMechanism(mechanism));
  const msk = mechanism === 'AWS_MSK_IAM';
  const tls: ArazzoBrokerTls = {};
  for (const key of ['caPath', 'certPath', 'keyPath'] as const) {
    const path = trimmed(draft[key]);
    if (path) tls[key] = path;
  }
  const login: ArazzoBrokerLogin = {
    ...(username && trimmed(draft.username) ? { username: trimmed(draft.username) } : {}),
    ...(mechanism ? { mechanism: mechanism as ArazzoKafkaLoginMechanism } : {}),
    ...(msk && trimmed(draft.region) ? { region: trimmed(draft.region) } : {}),
    ...(msk && trimmed(draft.profile) ? { profile: trimmed(draft.profile) } : {}),
    ...(Object.keys(tls).length > 0 ? { tls } : {}),
  };
  return login;
}

export interface ArazzoLoginSecretStore {
  put: typeof putBrokerSecret;
  remove: typeof removeBrokerSecret;
}

const mainSecretStore: ArazzoLoginSecretStore = {
  put: putBrokerSecret,
  remove: removeBrokerSecret,
};

/**
 * Validates a draft, stores the secrets that were typed, deletes the ones the
 * login no longer uses, and returns the row to keep in the store.
 */
export async function saveArazzoBrokerLogin(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>,
  server: Pick<ArazzoBrokerServer, 'key' | 'protocol'>,
  draft: ArazzoLoginDraft,
  secrets: ArazzoLoginSecretStore = mainSecretStore
): Promise<ArazzoStoredBrokerLogin> {
  const { key, protocol } = server;
  const login = draftLogin(protocol, draft);
  const problem = brokerLoginProblem(protocol, login);
  if (problem) throw new Error(problem);
  const previous = document.brokerLogins?.[key];
  const needsSecret = brokerLoginNeedsSecret(protocol, login);
  const hasPassword = needsSecret && (draft.password !== '' || previous?.hasPassword === true);
  if (protocol === 'kafka' && needsSecret && !hasPassword) {
    throw new Error(
      login.mechanism === 'OAUTHBEARER' ? 'Enter the OAuth token.' : 'Enter the password.'
    );
  }
  const passphrase = draft.tlsPassphrase ?? '';
  const hasKey = login.tls?.keyPath !== undefined;
  if (passphrase !== '' && !hasKey) {
    throw new Error('A key passphrase needs a client key file.');
  }
  const hasTlsPassphrase = hasKey && (passphrase !== '' || previous?.hasTlsPassphrase === true);

  const passwordKey = arazzoLoginStorageKey(document.id, key);
  const passphraseKey = arazzoTlsPassphraseStorageKey(document.id, key);
  if (needsSecret && draft.password !== '') {
    await secrets.put(passwordKey, draft.password, `Arazzo broker login ${key}`);
  } else if (!needsSecret && previous?.hasPassword) {
    await secrets.remove(passwordKey);
  }
  if (hasKey && passphrase !== '') {
    await secrets.put(passphraseKey, passphrase, `Arazzo broker key passphrase ${key}`);
  } else if (!hasKey && previous?.hasTlsPassphrase) {
    await secrets.remove(passphraseKey);
  }
  return { ...login, hasPassword, ...(hasTlsPassphrase ? { hasTlsPassphrase: true } : {}) };
}

/** Deletes the stored secrets of every login of a document (or of one key). */
export async function removeArazzoBrokerLogins(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>,
  onlyKey?: string,
  remove: typeof removeBrokerSecret = removeBrokerSecret
): Promise<void> {
  const keys = onlyKey ? [onlyKey] : Object.keys(document.brokerLogins ?? {});
  const storageKeys = keys.flatMap((key) => [
    arazzoLoginStorageKey(document.id, key),
    arazzoTlsPassphraseStorageKey(document.id, key),
  ]);
  await Promise.all(storageKeys.map((key) => remove(key).catch(() => undefined)));
}

const TLS_PROTOCOLS = new Set(['kafka-secure', 'secure-mqtt', 'mqtts']);

/**
 * True when the AsyncAPI server is declared with a TLS protocol (`kafkas:` /
 * `mqtts:` at run time), the only servers a client certificate is sent to.
 */
export function brokerServerUsesTls(
  sources: ArazzoSources,
  server: Pick<ArazzoBrokerServer, 'source' | 'server'>
): boolean {
  const document = sources[server.source]?.document as
    | { servers?: Record<string, { protocol?: unknown } | undefined> }
    | undefined;
  const protocol = document?.servers?.[server.server]?.protocol;
  return typeof protocol === 'string' && TLS_PROTOCOLS.has(protocol.toLowerCase());
}

/** What the desktop transport needs to log in to one broker. */
export interface ArazzoDesktopLogin extends ArazzoBrokerLogin {
  /** Main-side storage key of the password or OAuth token, when one is stored. */
  passwordKey?: string;
  /** Main-side storage key of the client key passphrase, when one is stored. */
  tlsPassphraseKey?: string;
}

export function desktopLoginResolver(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>
): (target: ArazzoMessageTarget) => ArazzoDesktopLogin | undefined {
  return (target) => {
    const found = findBrokerLogin(document.brokerLogins, target);
    if (!found) return undefined;
    const { hasPassword, hasTlsPassphrase, ...login } = found.login;
    return {
      ...login,
      ...(hasPassword ? { passwordKey: arazzoLoginStorageKey(document.id, found.key) } : {}),
      ...(hasTlsPassphrase
        ? { tlsPassphraseKey: arazzoTlsPassphraseStorageKey(document.id, found.key) }
        : {}),
    };
  };
}

/** The main-side secret operations the transport uses (injectable for tests). */
export interface ArazzoSecretOps {
  copy(fromKey: string, toKey: string): Promise<boolean>;
  remove(key: string): Promise<void>;
}

export const brokerSecretOps: ArazzoSecretOps = {
  copy: (fromKey, toKey) => copyBrokerSecret(fromKey, toKey),
  remove: (key) => removeBrokerSecret(key),
};
