import {
  type ArazzoBrokerLogin,
  findBrokerLogin,
  isKafkaSaslMechanism,
} from '@shared/arazzo/broker-login';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { copyBrokerSecret, putBrokerSecret, removeBrokerSecret } from '@/lib/shared/broker-secrets';
import type { ArazzoStoredBrokerLogin, ArazzoStoredDocument } from '@/store/useArazzoWorkflowStore';

/**
 * Desktop broker logins for Arazzo message steps. The password is written once
 * into Electron main's secret-handle store under a key derived from the
 * document and server; the renderer never reads it back. For a run, main
 * copies it to the handle bound to the run's short-lived Kafka / MQTT
 * connection (the only handle the broker handlers accept for that
 * connection), and the copy is deleted when the run ends.
 */
export function arazzoLoginStorageKey(documentId: string, loginKey: string): string {
  return `arazzo:${documentId}:${loginKey}:password`;
}

export interface ArazzoLoginDraft {
  username: string;
  mechanism?: string;
  /** Empty keeps the stored password. */
  password: string;
}

/** Stores the password (when typed) and returns the row to keep in the store. */
export async function saveArazzoBrokerLogin(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>,
  loginKey: string,
  draft: ArazzoLoginDraft,
  put: typeof putBrokerSecret = putBrokerSecret
): Promise<ArazzoStoredBrokerLogin> {
  const username = draft.username.trim();
  if (!username) throw new Error('Enter a user name.');
  const mechanism = draft.mechanism?.toUpperCase();
  if (mechanism !== undefined && mechanism !== '' && !isKafkaSaslMechanism(mechanism)) {
    throw new Error('Choose PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512.');
  }
  const previous = document.brokerLogins?.[loginKey];
  if (draft.password !== '') {
    await put(
      arazzoLoginStorageKey(document.id, loginKey),
      draft.password,
      `Arazzo broker login ${loginKey}`
    );
  }
  return {
    username,
    ...(mechanism ? { mechanism } : {}),
    hasPassword: draft.password !== '' || previous?.hasPassword === true,
  };
}

/** Deletes the stored passwords of every login of a document (or of one key). */
export async function removeArazzoBrokerLogins(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>,
  onlyKey?: string,
  remove: typeof removeBrokerSecret = removeBrokerSecret
): Promise<void> {
  const keys = onlyKey ? [onlyKey] : Object.keys(document.brokerLogins ?? {});
  await Promise.all(
    keys.map((key) => remove(arazzoLoginStorageKey(document.id, key)).catch(() => undefined))
  );
}

/** What the desktop transport needs to log in to one broker. */
export interface ArazzoDesktopLogin extends ArazzoBrokerLogin {
  /** Main-side storage key of the password, when one is stored. */
  passwordKey?: string;
}

export function desktopLoginResolver(
  document: Pick<ArazzoStoredDocument, 'id' | 'brokerLogins'>
): (target: ArazzoMessageTarget) => ArazzoDesktopLogin | undefined {
  return (target) => {
    const found = findBrokerLogin(document.brokerLogins, target);
    if (!found) return undefined;
    const { hasPassword, ...login } = found.login;
    return {
      ...login,
      ...(hasPassword ? { passwordKey: arazzoLoginStorageKey(document.id, found.key) } : {}),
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
