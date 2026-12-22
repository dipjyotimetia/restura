import { open } from 'node:fs/promises';
import {
  type ArazzoBrokerLogin,
  type ArazzoBrokerServer,
  brokerLoginNeedsSecret,
  brokerLoginProblem,
  brokerLoginServerProblem,
  findBrokerLogin,
  kafkaPasswordLogin,
} from '@shared/arazzo/broker-login';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import {
  createMskIamTokenProvider,
  type MskIamCredentials,
} from '@shared/protocol/kafka-sasl-token';
import { awsSignInOptions } from '../envProxy';
import type { BrokerPolicy, CliBrokerTls } from './broker-guard';

/**
 * Broker logins for the CLI's Arazzo message steps: turns a `--broker-auth`
 * login and `--broker-tls` files into `@platformatic/kafka` and mqtt.js
 * options when a broker is dialled. Passwords, OAUTHBEARER tokens and key
 * passphrases are read from the environment variables the flags name, and
 * TLS files from disk, here and nowhere else; errors name the variable or the
 * path, never a value or file content. AWS MSK IAM signs a token with the
 * AWS SDK's default credential chain (optionally a named profile), so the
 * CLI never holds an AWS secret of its own.
 */

/** Largest TLS file (CA bundle, certificate, key) read for a broker. */
export const TLS_FILE_MAX_BYTES = 256 * 1024;

/** Returns the credential loader for an MSK IAM login's optional AWS profile. */
export type AwsCredentialLoader = (profile: string | undefined) => () => Promise<MskIamCredentials>;

export interface BrokerAuthDependencies {
  env?: NodeJS.ProcessEnv;
  /** Injectable for tests; defaults to `fromNodeProviderChain`. */
  awsCredentials?: AwsCredentialLoader;
}

/** The AWS SDK default chain, imported lazily so other commands do not load it. */
export const defaultAwsCredentials: AwsCredentialLoader = (profile) => {
  let provider: Promise<() => Promise<MskIamCredentials>> | undefined;
  return async () => {
    provider ??= import('@aws-sdk/credential-providers').then(({ fromNodeProviderChain }) =>
      fromNodeProviderChain({
        ...(profile ? { profile } : {}),
        ...awsSignInOptions(),
      })
    );
    const credentials = await (await provider)();
    return {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      expiration: credentials.expiration,
    };
  };
};

/** One MSK token provider per login per run: the policy object lives for one run. */
const mskProviders = new WeakMap<BrokerPolicy, Map<string, () => Promise<string>>>();

function mskTokenProvider(
  policy: BrokerPolicy,
  key: string,
  login: ArazzoBrokerLogin,
  awsCredentials: AwsCredentialLoader
): () => Promise<string> {
  let byKey = mskProviders.get(policy);
  if (!byKey) {
    byKey = new Map();
    mskProviders.set(policy, byKey);
  }
  let provider = byKey.get(key);
  if (!provider) {
    const load = awsCredentials(login.profile);
    provider = createMskIamTokenProvider(login.region ?? '', async () => {
      try {
        return await load();
      } catch (error) {
        throw new Error(
          `Broker login '${key}' could not load AWS credentials for MSK IAM: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
    byKey.set(key, provider);
  }
  return provider;
}

function envValue(env: NodeJS.ProcessEnv, variable: string, what: string, key: string): string {
  const value = env[variable];
  if (value === undefined || value === '') {
    // Names the variable, never a value.
    throw new Error(
      `Broker login '${key}' reads its ${what} from the environment variable ${variable}, which is not set.`
    );
  }
  return value;
}

class TlsFileError extends Error {}

async function readTlsFile(path: string, what: string, key: string): Promise<Buffer> {
  const tooLarge = () =>
    new TlsFileError(
      `The TLS ${what} file ${path} for broker login '${key}' is larger than ${TLS_FILE_MAX_BYTES / 1024} KiB.`
    );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, 'r');
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new TlsFileError(
        `The TLS ${what} path ${path} for broker login '${key}' is not a file.`
      );
    }
    if (info.size > TLS_FILE_MAX_BYTES) throw tooLarge();
    const data = await handle.readFile();
    if (data.length > TLS_FILE_MAX_BYTES) throw tooLarge();
    return data;
  } catch (error) {
    if (error instanceof TlsFileError) throw error;
    // The path and the error code only: never the content or a raw message.
    const code = (error as NodeJS.ErrnoException | undefined)?.code ?? 'unreadable';
    throw new Error(
      `Could not read the TLS ${what} file ${path} for broker login '${key}' (${code}).`
    );
  } finally {
    await handle?.close().catch(() => {});
  }
}

export interface BrokerTlsMaterial {
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  passphrase?: string;
}

async function readTlsMaterial(
  tls: CliBrokerTls,
  key: string,
  env: NodeJS.ProcessEnv
): Promise<BrokerTlsMaterial> {
  const out: BrokerTlsMaterial = {};
  // `ca` replaces Node's default trust store for this broker only.
  if (tls.caPath) out.ca = await readTlsFile(tls.caPath, 'CA', key);
  if (tls.certPath) out.cert = await readTlsFile(tls.certPath, 'certificate', key);
  if (tls.keyPath) out.key = await readTlsFile(tls.keyPath, 'key', key);
  if (tls.passphraseEnv) out.passphrase = envValue(env, tls.passphraseEnv, 'key passphrase', key);
  return out;
}

interface ResolvedBrokerAuth {
  /** The login key, for messages. */
  key: string;
  /** The login without secrets: what the shared rules check. */
  login: ArazzoBrokerLogin;
  /** Password or OAUTHBEARER token, read from the environment. */
  secret?: string;
  tls?: BrokerTlsMaterial;
}

/**
 * The login and TLS files that apply to `target`, checked with the shared
 * rules against the dialled URL, with secrets and files read now. Undefined
 * when neither `--broker-auth` nor `--broker-tls` names the target.
 */
async function resolveBrokerAuth(
  target: ArazzoMessageTarget,
  url: URL,
  protocol: ArazzoBrokerServer['protocol'],
  policy: BrokerPolicy,
  env: NodeJS.ProcessEnv
): Promise<ResolvedBrokerAuth | undefined> {
  const auth = findBrokerLogin(policy.logins, target);
  const tls = findBrokerLogin(policy.tls, target);
  const key = auth?.key ?? tls?.key;
  if (key === undefined) return undefined;
  const { passwordEnv, ...authLogin } = auth?.login ?? {};
  const login: ArazzoBrokerLogin = {
    ...authLogin,
    ...(tls
      ? {
          tls: {
            ...(tls.login.caPath ? { caPath: tls.login.caPath } : {}),
            ...(tls.login.certPath ? { certPath: tls.login.certPath } : {}),
            ...(tls.login.keyPath ? { keyPath: tls.login.keyPath } : {}),
          },
        }
      : {}),
  };
  const problem =
    brokerLoginProblem(protocol, login) ??
    brokerLoginServerProblem(login, {
      protocol,
      secure: url.protocol === 'kafkas:' || url.protocol === 'mqtts:',
      host: url.host,
    });
  if (problem) throw new Error(`Broker login '${key}': ${problem}`);
  if (brokerLoginNeedsSecret(protocol, login) && !passwordEnv) {
    throw new Error(`Broker login '${key}' needs an environment variable for its secret.`);
  }
  return {
    key,
    login,
    ...(passwordEnv ? { secret: envValue(env, passwordEnv, 'secret', key) } : {}),
    ...(tls ? { tls: await readTlsMaterial(tls.login, tls.key, env) } : {}),
  };
}

export interface KafkaSaslOptions {
  mechanism: 'PLAIN' | 'SCRAM-SHA-256' | 'SCRAM-SHA-512' | 'OAUTHBEARER';
  username?: string;
  password?: string;
  token?: string | (() => Promise<string>);
}

export interface KafkaAuthOptions {
  sasl?: KafkaSaslOptions;
  /** Set for `kafkas:` only; the library negotiates TLS on the guarded socket. */
  tls?: BrokerTlsMaterial;
}

/** `@platformatic/kafka` `sasl` and `tls` options for `target`, dialled at `url`. */
export async function kafkaAuthOptions(
  target: ArazzoMessageTarget,
  url: URL,
  policy: BrokerPolicy,
  dependencies: BrokerAuthDependencies = {}
): Promise<KafkaAuthOptions> {
  const env = dependencies.env ?? process.env;
  const resolved = await resolveBrokerAuth(target, url, 'kafka', policy, env);
  const tls = url.protocol === 'kafkas:' ? { tls: resolved?.tls ?? {} } : {};
  if (!resolved) return tls;
  const { key, login, secret } = resolved;
  const password = kafkaPasswordLogin(login);
  if (password && secret !== undefined) return { ...tls, sasl: { ...password, password: secret } };
  if (login.mechanism === 'OAUTHBEARER' && secret !== undefined) {
    return { ...tls, sasl: { mechanism: 'OAUTHBEARER', token: secret } };
  }
  if (login.mechanism === 'AWS_MSK_IAM') {
    // MSK IAM rides on SASL/OAUTHBEARER with a SigV4-presigned token.
    const awsCredentials = dependencies.awsCredentials ?? defaultAwsCredentials;
    return {
      ...tls,
      sasl: {
        mechanism: 'OAUTHBEARER',
        token: mskTokenProvider(policy, key, login, awsCredentials),
      },
    };
  }
  return tls;
}

export interface MqttAuthOptions extends BrokerTlsMaterial {
  username?: string;
  password?: string;
}

/** mqtt.js login and TLS options for `target`, dialled at `url`. */
export async function mqttAuthOptions(
  target: ArazzoMessageTarget,
  url: URL,
  policy: BrokerPolicy,
  dependencies: BrokerAuthDependencies = {}
): Promise<MqttAuthOptions> {
  const env = dependencies.env ?? process.env;
  const resolved = await resolveBrokerAuth(target, url, 'mqtt', policy, env);
  if (!resolved) return {};
  return {
    ...(resolved.login.username ? { username: resolved.login.username } : {}),
    ...(resolved.secret !== undefined ? { password: resolved.secret } : {}),
    ...resolved.tls,
  };
}
