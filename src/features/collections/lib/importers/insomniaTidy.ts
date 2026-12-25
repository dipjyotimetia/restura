import { LosslessNumber } from '@/lib/shared/losslessJson';
import { isRecord } from './brunoParts';

/**
 * Insomnia exports are YAML or JSON that people also edit by hand: an unquoted
 * number, an empty value or a stray `null` row must not refuse the whole
 * import. These helpers bring a document to the shapes the converters expect;
 * a node that is not an object is left out.
 */

/** Scalars as text (`8080`, `true`); anything else reads as absent. */
function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  return typeof value === 'number' || typeof value === 'boolean' || value instanceof LosslessNumber
    ? String(value)
    : undefined;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

const NODE_TEXT = [
  '_id',
  '_type',
  'parentId',
  'name',
  'method',
  'url',
  'preRequestScript',
  'afterResponseScript',
];
const NODE_ROWS = ['headers', 'parameters', 'pathParameters', 'metadata'];
const NODE_OBJECTS = ['authentication', 'environment', 'data', 'meta', 'settings'];

/** Replace each present `keys` field with `read(value)`, dropping it when that is undefined. */
function mapFields(
  node: Record<string, unknown>,
  keys: readonly string[],
  read: (value: unknown) => unknown
): Record<string, unknown> {
  const present = keys.filter((key) => key in node);
  const dropped = new Set(present.filter((key) => read(node[key]) === undefined));
  return {
    ...Object.fromEntries(Object.entries(node).filter(([key]) => !dropped.has(key))),
    ...Object.fromEntries(
      present.filter((key) => !dropped.has(key)).map((key) => [key, read(node[key])])
    ),
  };
}

function tidyRows(value: unknown): Record<string, unknown>[] {
  return records(value).map((row) => ({
    ...mapFields(row, ['description'], text),
    name: text(row.name) ?? '',
    value: text(row.value) ?? '',
  }));
}

function tidyBody(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const body = mapFields(value, ['mimeType', 'text', 'fileName'], text);
  return mapFields(body, ['params'], (params) =>
    Array.isArray(params) ? tidyRows(params) : undefined
  );
}

const recordOnly = (value: unknown) => (isRecord(value) ? value : undefined);

/** One request, folder, workspace or environment of either export version. */
function tidyNode(node: Record<string, unknown>): Record<string, unknown> {
  let out = mapFields(node, NODE_TEXT, text);
  out = mapFields(out, NODE_ROWS, tidyRows);
  out = mapFields(out, NODE_OBJECTS, recordOnly);
  out = mapFields(out, ['body'], tidyBody);
  out = mapFields(out, ['scripts'], (scripts) =>
    isRecord(scripts) ? mapFields(scripts, ['preRequest', 'afterResponse'], text) : undefined
  );
  // A `children` list is what makes a v5 node a folder.
  return mapFields(out, ['children'], (children) =>
    Array.isArray(children) ? tidyInsomniaNodes(children) : undefined
  );
}

export function tidyInsomniaNodes(value: unknown): Record<string, unknown>[] {
  return records(value).map(tidyNode);
}

/** A v5 document: `collection` nodes plus the base and sub-environments. */
export function tidyInsomniaV5(doc: Record<string, unknown>): Record<string, unknown> {
  const { environments, collection, ...rest } = doc;
  return {
    ...mapFields(rest, ['name'], text),
    collection: tidyInsomniaNodes(collection),
    ...(isRecord(environments)
      ? {
          environments: {
            ...tidyNode(environments),
            subEnvironments: tidyInsomniaNodes(environments.subEnvironments),
          },
        }
      : {}),
  };
}
