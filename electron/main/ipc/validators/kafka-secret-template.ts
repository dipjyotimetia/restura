import { replaceVariableTokensInJson } from '@shared/variables/json-string-scan';
import { z } from 'zod';
import { KafkaConnectSchema, KafkaProduceSchema } from './kafka';

/**
 * Kafka connects and produces carrying desktop secret `{{vars}}` (#890).
 *
 * The renderer leaves a desktop-secret token in a field for Electron main to
 * resolve, so the field holds a template (`{{host}}:9092`, `orders-{{env}}`)
 * that the broker / topic syntax rules reject. These schemas check the
 * template with each such token standing in as a short valid value, return the
 * config with the tokens intact, and main validates the substituted config with
 * the strict schema again before anything reaches a broker.
 */

export type KafkaTemplateField = 'broker' | 'username' | 'topic' | 'key' | 'value' | 'header';
type MapText = (text: string, field: KafkaTemplateField) => string;

const STAND_IN = '1';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function mapKey(
  holder: Record<string, unknown>,
  key: string,
  field: KafkaTemplateField,
  map: MapText
) {
  const value = holder[key];
  return typeof value === 'string' ? { ...holder, [key]: map(value, field) } : holder;
}

/** A record field's text: UTF-8 data or schema-encoded JSON text, never Base64. */
function mapDataField(value: unknown, field: KafkaTemplateField, map: MapText): unknown {
  if (!isRecord(value) || (value.encoding !== 'utf8' && value.encoding !== 'schema')) return value;
  return mapKey(value, 'data', field, map);
}

/** Apply `map` to each connect field that may hold a token: every broker and the SASL username. */
export function mapKafkaConnectTemplate<T>(cfg: T, map: MapText): T {
  if (!isRecord(cfg)) return cfg;
  const out: Record<string, unknown> = { ...cfg };
  if (Array.isArray(cfg.bootstrapBrokers)) {
    out.bootstrapBrokers = cfg.bootstrapBrokers.map((broker: unknown) =>
      typeof broker === 'string' ? map(broker, 'broker') : broker
    );
  }
  if (isRecord(cfg.auth) && isRecord(cfg.auth.sasl)) {
    out.auth = { ...cfg.auth, sasl: mapKey(cfg.auth.sasl, 'username', 'username', map) };
  }
  return out as T;
}

/** Apply `map` to each produce field that may hold a token: topic, key, value, header names and values. */
export function mapKafkaProduceTemplate<T>(cfg: T, map: MapText): T {
  if (!isRecord(cfg) || !isRecord(cfg.record)) return cfg;
  const source = cfg.record;
  const record: Record<string, unknown> = mapKey(source, 'topic', 'topic', map);
  if ('key' in source) record.key = mapDataField(source.key, 'key', map);
  if ('value' in source) record.value = mapDataField(source.value, 'value', map);
  if (Array.isArray(source.headers)) {
    record.headers = source.headers.map((header: unknown) =>
      isRecord(header)
        ? {
            ...header,
            key: mapDataField(header.key, 'header', map),
            value: mapDataField(header.value, 'header', map),
          }
        : header
    );
  }
  return { ...cfg, record } as T;
}

function secretNames(raw: unknown): ReadonlySet<string> {
  const vars = isRecord(raw) ? raw.secretVariables : undefined;
  return new Set(isRecord(vars) ? Object.keys(vars) : []);
}

function withSecretTokens<S extends z.ZodType>(
  schema: S,
  mapTemplate: <T>(cfg: T, map: MapText) => T
): z.ZodType<z.output<S>> {
  return z.unknown().transform((raw, ctx): z.output<S> => {
    const names = secretNames(raw);
    const mask = (text: string) =>
      replaceVariableTokensInJson(text, (name, token) => (names.has(name) ? STAND_IN : token));
    const originals: string[] = [];
    const masked =
      names.size === 0
        ? raw
        : mapTemplate(raw, (text) => {
            originals.push(text);
            return mask(text);
          });
    const parsed = schema.safeParse(masked);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
      }
      return z.NEVER;
    }
    if (names.size === 0) return parsed.data;
    // Put each template back; the fields are visited in the same order.
    let index = 0;
    let aligned = true;
    const restored = mapTemplate(parsed.data, (text) => {
      const original = originals[index++];
      if (original === undefined || mask(original) !== text) aligned = false;
      return original ?? text;
    });
    if (!aligned || index !== originals.length) {
      ctx.addIssue({ code: 'custom', message: 'Invalid secret variable template' });
      return z.NEVER;
    }
    return restored;
  }) as unknown as z.ZodType<z.output<S>>;
}

/** KafkaConnectSchema for a connect whose brokers / SASL username may hold secret tokens. */
export const KafkaConnectTemplateSchema = withSecretTokens(
  KafkaConnectSchema,
  mapKafkaConnectTemplate
);

/** KafkaProduceSchema for a produce whose record text fields may hold secret tokens. */
export const KafkaProduceTemplateSchema = withSecretTokens(
  KafkaProduceSchema,
  mapKafkaProduceTemplate
);
