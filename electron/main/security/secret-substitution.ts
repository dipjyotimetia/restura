/**
 * Desktop-secret `{{vars}}` across the fields of a live connection (#890):
 * Socket.IO, MQTT and Kafka connects and sends.
 *
 * The renderer keeps a desktop-secret token literal (ADR-0007: it never holds
 * the value) and passes the referenced SecretRefs alongside. Main resolves
 * them once per connect / send, substitutes them into each field right before
 * the wire, and keeps every plaintext so the connection's redactor can scrub
 * it from anything sent back to the renderer (events, echoes, errors, logs).
 * The renderer has already refused a send in which a value (not the user) put
 * a secret token, so every token here was written in the field. Unknown
 * tokens stay as written. Errors name the variable, never a value.
 */
import type { ProtocolSecretValue } from '@shared/protocol/types';
import {
  encodeForJsonContext,
  replaceVariableTokensInJson,
} from '@shared/variables/json-string-scan';
import { resolveSecretVariableValues } from './secret-variable-materializer';
import type { SecretRedactor } from './ws-handshake-auth';

/** Nesting limit for structured payloads (Socket.IO args / auth). */
const MAX_DEPTH = 64;

export interface SecretSubstitution {
  /** False when no secret variable was passed: every method is the identity. */
  readonly active: boolean;
  /**
   * Substitute into one text field. With `json`, a token inside a JSON string
   * literal gets a JSON-escaped value (the renderer's rule for its own values).
   */
  text: (text: string, options?: { json?: boolean }) => string;
  /**
   * Substitute into every string, and every object key, of a JSON-like value
   * (already parsed, so no escaping). Binary values pass through untouched.
   */
  deep: <T>(value: T) => T;
  /** Every plaintext resolved or written so far, for the connection's redactor. */
  readonly secrets: string[];
}

const NONE: SecretSubstitution = {
  active: false,
  text: (text) => text,
  deep: (value) => value,
  secrets: [],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Map every string (and plain-object key) of `value` through `map`. Arrays and
 * plain objects are copied; anything else (numbers, binary) is kept as is.
 * `Object.fromEntries` keeps a `__proto__` key an own property.
 */
export function mapStringsDeep<T>(value: T, map: (text: string) => string, depth = 0): T {
  if (typeof value === 'string') return map(value) as T;
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => mapStringsDeep(v, map, depth + 1)) as T;
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [map(k), mapStringsDeep(v, map, depth + 1)])
  ) as T;
}

/** Resolve `secretVariables` once; the returned substitution serves every field. */
export async function resolveSecretSubstitution(
  secretVariables: Record<string, ProtocolSecretValue> | undefined,
  signal?: AbortSignal
): Promise<SecretSubstitution> {
  if (!secretVariables || Object.keys(secretVariables).length === 0) return NONE;
  const values = await resolveSecretVariableValues(secretVariables, signal);
  signal?.throwIfAborted();
  const secrets = new Set<string>(Object.values(values));
  const text = (input: string, options: { json?: boolean } = {}): string =>
    replaceVariableTokensInJson(input, (name, raw, inString) => {
      if (!Object.hasOwn(values, name)) return raw;
      const value = encodeForJsonContext(values[name] as string, !!options.json && inString);
      secrets.add(value);
      return value;
    });
  return {
    active: true,
    text,
    deep: (value) => mapStringsDeep(value, (s) => text(s)),
    get secrets() {
      return [...secrets].filter(Boolean);
    },
  };
}

/**
 * Scrub base64-carried bytes: decoded as UTF-8, redacted, and re-encoded only
 * when a secret was actually there (other bytes stay byte-for-byte).
 */
export function redactBase64(base64: string, redact: SecretRedactor): string {
  const text = Buffer.from(base64, 'base64').toString('utf8');
  const scrubbed = redact(text);
  return scrubbed === text ? base64 : Buffer.from(scrubbed, 'utf8').toString('base64');
}

/**
 * Scrub a structured payload bound for the renderer (Socket.IO event / ack
 * args): every string and key, and the bytes of each `{ $binary }` marker.
 */
export function redactDeep<T>(value: T, redact: SecretRedactor, depth = 0): T {
  if (typeof value === 'string') return redact(value) as T;
  if (depth >= MAX_DEPTH || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact, depth + 1)) as T;
  if (!isPlainObject(value)) return value;
  const entries = Object.entries(value);
  const [first] = entries;
  if (entries.length === 1 && first?.[0] === '$binary' && typeof first[1] === 'string') {
    return { $binary: redactBase64(first[1], redact) } as T;
  }
  return Object.fromEntries(
    entries.map(([k, v]) => [redact(k), redactDeep(v, redact, depth + 1)])
  ) as T;
}

/** A resolver failure for the renderer: names the variable, never a value. */
export function secretVariableError(err: unknown): string {
  return `Secret variable unavailable: ${err instanceof Error ? err.message : 'unknown error'}`;
}
