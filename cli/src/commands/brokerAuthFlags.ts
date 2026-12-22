import { brokerLoginProblem, isKafkaSaslMechanism } from '@shared/arazzo/broker-login';
import type { EnvProxy } from '@shared/protocol/env-proxy';
import { explicitProxy } from '../runner/envProxy';
import type { CliBrokerLogin, CliBrokerTls } from '../runner/executors/broker-guard.js';

/**
 * `--broker-auth` and `--broker-tls` for `restura workflow run`. Both name a
 * login by `<source>.<server>` or `<source>` and carry no secret: passwords,
 * OAUTHBEARER tokens and key passphrases are environment variable names, read
 * when the broker is dialled, so they never reach argv, shell history or
 * reports. Errors never echo a flag value that could be a secret typed by
 * mistake.
 */

/**
 * `name=value` pairs; the value may contain `=`. `echo: false` keeps a
 * malformed pair out of the error, for flags whose value may be mistyped as a
 * secret.
 */
export function parsePairs(
  flag: string,
  pairs: string[] | undefined,
  echo = true
): Record<string, string> {
  // No prototype: a pair named `__proto__` is kept as a key, not dropped.
  const out = Object.create(null) as Record<string, string>;
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf('=');
    const key = eq < 0 ? '' : pair.slice(0, eq).trim();
    if (!key || eq === pair.length - 1) {
      throw new Error(`${flag} expects name=value${echo ? `, got: ${pair}` : '.'}`);
    }
    out[key] = pair.slice(eq + 1);
  }
  return out;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const BROKER_AUTH_FORMS = [
  'plain:<user>:<ENV>',
  'scram-sha-256:<user>:<ENV>',
  'scram-sha-512:<user>:<ENV>',
  'oauthbearer:<TOKEN_ENV>',
  'aws-msk-iam:<region>[:<profile>]',
  'basic:<user>:<ENV> (MQTT)',
];

function formsError(key: string, detail: string): Error {
  return new Error(
    `--broker-auth for ${key}: ${detail} Use name=${BROKER_AUTH_FORMS.join(' | ')}.`
  );
}

/** A `<mechanism>:<user>:<ENV>` login; the user name may contain `:`. */
function passwordLogin(key: string, parts: string[]): { username: string; passwordEnv: string } {
  const passwordEnv = parts.pop() ?? '';
  const username = parts.join(':');
  if (!username || !ENV_NAME.test(passwordEnv)) {
    throw formsError(key, 'expected <user>:<ENV_VAR> after the mechanism.');
  }
  return { username, passwordEnv };
}

function parseOne(key: string, value: string): CliBrokerLogin {
  const parts = value.split(':');
  const mechanism = (parts.shift() ?? '').toLowerCase();
  if (mechanism === 'basic') return passwordLogin(key, parts);
  if (mechanism === 'oauthbearer') {
    const [tokenEnv, ...rest] = parts;
    if (!tokenEnv || rest.length > 0 || !ENV_NAME.test(tokenEnv)) {
      throw formsError(key, 'oauthbearer takes one environment variable name.');
    }
    return { mechanism: 'OAUTHBEARER', passwordEnv: tokenEnv };
  }
  if (mechanism === 'aws-msk-iam') {
    const [region, profile, ...rest] = parts;
    if (!region || rest.length > 0 || profile === '') {
      throw formsError(key, 'aws-msk-iam takes a region and an optional AWS profile.');
    }
    return { mechanism: 'AWS_MSK_IAM', region, ...(profile ? { profile } : {}) };
  }
  const upper = mechanism.toUpperCase();
  if (isKafkaSaslMechanism(upper)) return { mechanism: upper, ...passwordLogin(key, parts) };
  throw formsError(key, 'unknown mechanism.');
}

/**
 * `--broker-auth <source[.server]>=<form>`, each form one of
 * {@link BROKER_AUTH_FORMS}. Checked with the shared login rules.
 */
export function parseBrokerLogins(pairs: string[] | undefined): Record<string, CliBrokerLogin> {
  const out: Record<string, CliBrokerLogin> = {};
  for (const [key, value] of Object.entries(parsePairs('--broker-auth', pairs, false))) {
    const login = parseOne(key, value);
    const protocol = login.mechanism === undefined ? 'mqtt' : 'kafka';
    const problem = brokerLoginProblem(protocol, login);
    if (problem) throw new Error(`--broker-auth for ${key}: ${problem}`);
    out[key] = login;
  }
  return out;
}

const TLS_KEYS = new Map<string, keyof CliBrokerTls>([
  ['ca', 'caPath'],
  ['cert', 'certPath'],
  ['key', 'keyPath'],
  ['passphrase-env', 'passphraseEnv'],
]);

function parseTlsOne(name: string, value: string): CliBrokerTls {
  const out: CliBrokerTls = {};
  for (const item of value.split(',')) {
    const eq = item.indexOf('=');
    const field = eq < 0 ? undefined : TLS_KEYS.get(item.slice(0, eq).trim());
    const path = eq < 0 ? '' : item.slice(eq + 1);
    if (!field) {
      throw new Error(
        `--broker-tls for ${name}: each item is ca=<file>, cert=<file>, key=<file> or passphrase-env=<ENV>.`
      );
    }
    if (!path) throw new Error(`--broker-tls for ${name}: ${item.slice(0, eq)} needs a value.`);
    if (out[field] !== undefined) {
      throw new Error(`--broker-tls for ${name}: ${item.slice(0, eq)} is given twice.`);
    }
    out[field] = path;
  }
  if (Boolean(out.certPath) !== Boolean(out.keyPath)) {
    throw new Error(`--broker-tls for ${name}: a client certificate needs both cert= and key=.`);
  }
  if (out.passphraseEnv !== undefined) {
    if (!out.keyPath) throw new Error(`--broker-tls for ${name}: passphrase-env needs key=.`);
    if (!ENV_NAME.test(out.passphraseEnv)) {
      throw new Error(
        `--broker-tls for ${name}: passphrase-env takes an environment variable name.`
      );
    }
  }
  return out;
}

/**
 * `--broker-tls <source[.server]>=ca=<file>,cert=<file>,key=<file>,passphrase-env=<ENV>`
 * (any subset; cert and key together). Paths may not contain `,`. The files
 * are read when the broker is dialled; `ca` replaces the default trust store
 * for that broker.
 */
export function parseBrokerTls(pairs: string[] | undefined): Record<string, CliBrokerTls> {
  const out: Record<string, CliBrokerTls> = {};
  for (const [key, value] of Object.entries(parsePairs('--broker-tls', pairs, false))) {
    out[key] = parseTlsOne(key, value);
  }
  return out;
}

/** Parse `--broker-proxy`. */
export function parseBrokerProxy(value: string | undefined): EnvProxy | undefined {
  if (value === undefined) return undefined;
  const proxy = explicitProxy(value, '--broker-proxy');
  // The Kafka client adds TLS itself and refuses a stream that is already encrypted.
  if (proxy.type === 'https') throw new Error('--broker-proxy must be an http:// proxy URL');
  return proxy;
}
