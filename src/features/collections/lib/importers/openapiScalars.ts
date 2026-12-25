import { LosslessNumber } from '@/lib/shared/losslessJson';

/**
 * YAML reads an unquoted `version: 1.0`, `swagger: 2.0`, `summary: 404` or
 * `tags: [2024]` as a number, where OpenAPI asks for text. The specs work in
 * every other tool, so read those fields as the text the author meant instead
 * of refusing the whole import.
 */
const TEXT_FIELDS = new Set(['title', 'version', 'summary', 'operationId', 'description', 'name']);
const TEXT_LISTS = new Set(['tags', 'consumes', 'produces']);
/** Sample data, where a number is a number. */
const VALUE_FIELDS = new Set(['example', 'examples', 'default', 'enum', 'const']);

const isScalar = (value: unknown): value is number | boolean | LosslessNumber =>
  typeof value === 'number' || typeof value === 'boolean' || value instanceof LosslessNumber;

function specVersion(value: unknown): unknown {
  if (typeof value !== 'number') return value;
  const text = value.toFixed(1);
  return text.startsWith('2.') ? text : `${text}.0`;
}

/** `note:` with nothing under it is a property of any type. */
function withoutBlankSchemas(properties: unknown): unknown {
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return properties;
  if (!Object.values(properties).includes(null)) return properties;
  return Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, value ?? {}]));
}

function convert(node: unknown, seen: WeakMap<object, unknown>): unknown {
  if (!node || typeof node !== 'object' || node instanceof LosslessNumber) return node;
  const done = seen.get(node);
  if (done) return done;
  if (Array.isArray(node)) {
    const list: unknown[] = [];
    seen.set(node, list);
    for (const entry of node) list.push(convert(entry, seen));
    return list;
  }
  const out: Record<string, unknown> = {};
  seen.set(node, out);
  for (const [key, value] of Object.entries(node)) {
    let next = value;
    if (key === 'properties') next = convert(withoutBlankSchemas(value), seen);
    else if (TEXT_FIELDS.has(key) && isScalar(value)) next = String(value);
    else if (TEXT_LISTS.has(key) && Array.isArray(value))
      next = value.map((entry) => (isScalar(entry) ? String(entry) : convert(entry, seen)));
    else if (!VALUE_FIELDS.has(key)) next = convert(value, seen);
    // defineProperty: a spec may name a schema property `__proto__`.
    Object.defineProperty(out, key, {
      value: next,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** A copy of the document with those fields as text and a usable title. */
export function normalizeOpenApiScalars(doc: Record<string, unknown>): Record<string, unknown> {
  const out = convert(doc, new WeakMap()) as Record<string, unknown>;
  const info = out.info as Record<string, unknown>;
  if (typeof info.title !== 'string' || !info.title.trim()) info.title = 'Imported API';
  if ('swagger' in out) out.swagger = specVersion(out.swagger);
  if ('openapi' in out) out.openapi = specVersion(out.openapi);
  return out;
}
