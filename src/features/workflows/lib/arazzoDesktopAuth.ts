import {
  type ArazzoBrokerServer,
  type ArazzoBrokerTls,
  brokerLoginNeedsSecret,
  brokerLoginProblem,
  brokerLoginServerProblem,
  kafkaPasswordLogin,
} from '@shared/arazzo/broker-login';
import {
  type KafkaSecretField,
  kafkaBoundSecretHandleId,
  kafkaSecretStorageKey,
  type MqttSecretField,
  mqttBoundSecretHandleId,
  mqttSecretStorageKey,
} from '@shared/protocol/broker-secret-id';
import { handleSecret, type SecretRef } from '@shared/secrets/secret-ref';
import type {
  KafkaAuthIpc,
  KafkaSaslIpc,
  MqttConnectIpc,
} from '../../../../electron/types/electron-api';
import type { ArazzoDesktopLogin } from './arazzoBrokerLogins';

/**
 * Builds the `auth` of a Kafka connect and the login fields of an MQTT connect
 * for an Arazzo run on desktop. Secrets cross IPC only as SecretRef handles
 * bound to the run's connection (`kafkaBoundSecretHandleId` /
 * `mqttBoundSecretHandleId`), the only ones main resolves for it (ADR-0007,
 * SEC-K3); TLS files cross as paths, read in main.
 */

/**
 * Copies a saved secret, in main, from `fromKey` to `boundKey` (the storage key
 * of the handle bound to the run's connection) and returns `true`, or `false`
 * when the saved secret is gone. The caller deletes the copy when the run ends.
 */
export type ArazzoBindSecret = (fromKey: string, boundKey: string) => Promise<boolean>;

interface AuthContext {
  connectionId: string;
  /** `kafkas:` / `mqtts:`. */
  secure: boolean;
  /** The server's `host:port`. */
  host: string;
  /** Names the login in errors (the AsyncAPI source). */
  label: string;
  bind: ArazzoBindSecret;
}

const MISSING: Record<'password' | 'token' | 'passphrase', string> = {
  password: 'The saved broker password is missing; enter it again in Broker logins.',
  token: 'The saved OAuth token is missing; enter it again in Broker logins.',
  passphrase: 'The saved key passphrase is missing; enter it again in Broker logins.',
};

async function bound(
  context: AuthContext,
  fromKey: string,
  storageKey: string,
  handleId: string,
  what: keyof typeof MISSING
): Promise<SecretRef> {
  if (!(await context.bind(fromKey, storageKey))) throw new Error(MISSING[what]);
  return handleSecret(handleId);
}

function kafkaSecret(
  context: AuthContext,
  fromKey: string,
  field: KafkaSecretField,
  what: keyof typeof MISSING
): Promise<SecretRef> {
  const { connectionId } = context;
  return bound(
    context,
    fromKey,
    kafkaSecretStorageKey(connectionId, field),
    kafkaBoundSecretHandleId(connectionId, field),
    what
  );
}

function mqttSecret(
  context: AuthContext,
  fromKey: string,
  field: MqttSecretField,
  what: keyof typeof MISSING
): Promise<SecretRef> {
  const { connectionId } = context;
  return bound(
    context,
    fromKey,
    mqttSecretStorageKey(connectionId, field),
    mqttBoundSecretHandleId(connectionId, field),
    what
  );
}

/** Refuses a login that is incomplete or does not fit the server, before any IPC. */
function assertUsable(
  protocol: ArazzoBrokerServer['protocol'],
  login: ArazzoDesktopLogin,
  context: AuthContext
): void {
  const problem =
    brokerLoginProblem(protocol, login) ??
    brokerLoginServerProblem(login, { protocol, secure: context.secure, host: context.host });
  if (problem) throw new Error(`Broker login for ${context.label}: ${problem}`);
}

/** The TLS paths of a login, with the passphrase handle when one is saved. */
function tlsFiles(
  files: ArazzoBrokerTls | undefined,
  passphrase: SecretRef | undefined
): ArazzoBrokerTls & { passphrase?: SecretRef } {
  return {
    ...(files?.caPath ? { caPath: files.caPath } : {}),
    ...(files?.certPath ? { certPath: files.certPath } : {}),
    ...(files?.keyPath ? { keyPath: files.keyPath } : {}),
    ...(passphrase ? { passphrase } : {}),
  };
}

async function kafkaSasl(
  login: ArazzoDesktopLogin,
  context: AuthContext
): Promise<KafkaSaslIpc | undefined> {
  if (login.mechanism === 'AWS_MSK_IAM') {
    // No secret: main signs the token with the named AWS profile's credentials.
    return {
      mechanism: 'AWS_MSK_IAM',
      region: login.region as string,
      credentials: { source: 'profile', profile: login.profile || 'default' },
    };
  }
  // A certificate-only login: no SASL.
  if (!brokerLoginNeedsSecret('kafka', login)) return undefined;
  const passwordLogin = kafkaPasswordLogin(login);
  if (!login.passwordKey) {
    const what = passwordLogin ? 'password' : 'token';
    throw new Error(
      `Broker login for ${context.label} has no ${what}; enter one in Broker logins.`
    );
  }
  if (passwordLogin) {
    const password = await kafkaSecret(context, login.passwordKey, 'sasl-password', 'password');
    return { ...passwordLogin, password };
  }
  // assertUsable leaves OAUTHBEARER as the only other mechanism with a secret.
  const token = await kafkaSecret(context, login.passwordKey, 'oauth-token', 'token');
  return { mechanism: 'OAUTHBEARER', token };
}

/**
 * The Kafka `auth` for one run connection: PLAINTEXT / SSL without a login;
 * SASL (PLAIN, SCRAM, OAUTHBEARER static token, AWS MSK IAM with a named
 * profile) over TLS on `kafkas:`; a certificate-only login is SSL with the
 * client certificate.
 */
export async function kafkaDesktopAuth(
  login: ArazzoDesktopLogin | undefined,
  context: AuthContext
): Promise<KafkaAuthIpc> {
  if (!login) {
    return context.secure
      ? { securityProtocol: 'SSL', tls: {} }
      : { securityProtocol: 'PLAINTEXT' };
  }
  assertUsable('kafka', login, context);
  const sasl = await kafkaSasl(login, context);
  if (!context.secure) {
    // assertUsable leaves a SASL login here: TLS files need a kafkas: server.
    return { securityProtocol: 'SASL_PLAINTEXT', sasl: sasl as KafkaSaslIpc };
  }
  const passphrase = login.tlsPassphraseKey
    ? await kafkaSecret(context, login.tlsPassphraseKey, 'tls-passphrase', 'passphrase')
    : undefined;
  const tls = tlsFiles(login.tls, passphrase);
  return sasl ? { securityProtocol: 'SASL_SSL', sasl, tls } : { securityProtocol: 'SSL', tls };
}

/** The login fields of an MQTT connect: user name, password and client certificate. */
export async function mqttDesktopAuth(
  login: ArazzoDesktopLogin | undefined,
  context: AuthContext
): Promise<Pick<MqttConnectIpc, 'username' | 'password' | 'tls'>> {
  if (!login) return {};
  assertUsable('mqtt', login, context);
  const password = login.passwordKey
    ? await mqttSecret(context, login.passwordKey, 'password', 'password')
    : undefined;
  // A passphrase is only saved with a key file, which assertUsable allows on mqtts: only.
  const passphrase = login.tlsPassphraseKey
    ? await mqttSecret(context, login.tlsPassphraseKey, 'tls-passphrase', 'passphrase')
    : undefined;
  const tls = tlsFiles(login.tls, passphrase);
  return {
    ...(login.username ? { username: login.username } : {}),
    ...(password ? { password } : {}),
    ...(Object.keys(tls).length > 0 ? { tls } : {}),
  };
}
