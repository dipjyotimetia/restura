/** Example values and form fields built from OpenAPI schemas. */

import { v4 as uuidv4 } from 'uuid';
import type { FormDataItem, OpenAPISchema } from '@/types';

/** A schema value as one-line text: an object (or a list holding one) as JSON. */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'object') return String(value);
  const flat = Array.isArray(value) && value.every((v) => v === null || typeof v !== 'object');
  return flat ? value.join(',') : JSON.stringify(value);
}

/** JSON Schema 2020-12 keywords (OAS 3.1) on top of the OAS 3.0 schema type. */
export type OpenAPISchema31 = Omit<OpenAPISchema, 'type'> & {
  type?: string | string[];
  const?: unknown;
  examples?: unknown[];
};

/**
 * A schema's JSON type. OAS 3.1 allows a list (`['string', 'null']`), and many
 * specs leave `type` out where another keyword already implies it.
 */
function schemaType(schema: OpenAPISchema31): string | undefined {
  if (Array.isArray(schema.type)) return schema.type.find((t) => t !== 'null') ?? schema.type[0];
  if (schema.type) return schema.type;
  if (schema.properties) return 'object';
  return schema.items ? 'array' : undefined;
}

/** The value the spec itself gives for a schema, if any. */
function statedExample(schema: OpenAPISchema31): unknown {
  return [schema.example, schema.const, schema.examples?.[0], schema.default].find(
    (value) => value !== undefined
  );
}

/** An object schema's properties, with the ones its `allOf` parts contribute. */
function allProperties(
  schema: OpenAPISchema | undefined,
  depth = 0
): Record<string, OpenAPISchema> {
  if (!schema || depth > MAX_EXAMPLE_DEPTH) return {};
  return Object.fromEntries([
    ...(schema.allOf ?? []).flatMap((part) => Object.entries(allProperties(part, depth + 1))),
    ...Object.entries(schema.properties ?? {}),
  ]);
}

/**
 * Whether a multipart property is a file part: `format: binary` (OAS 3.0),
 * `contentMediaType` / `contentEncoding` on a string (OAS 3.1), or an array of
 * such parts.
 */
function isFileSchema(schema: OpenAPISchema): boolean {
  const extended = schema as OpenAPISchema & {
    contentMediaType?: string;
    contentEncoding?: string;
  };
  const type = schemaType(schema);
  if (type === 'array' && schema.items) return isFileSchema(schema.items);
  if (schema.format === 'binary') return true;
  return (
    (type === undefined || type === 'string') &&
    (extended.contentMediaType !== undefined || extended.contentEncoding !== undefined)
  );
}

export function generateFormDataFromSchema(
  schema: OpenAPISchema | undefined,
  multipart = false
): FormDataItem[] {
  return Object.entries(allProperties(schema)).map(([key, prop]) =>
    multipart && isFileSchema(prop)
      ? {
          id: uuidv4(),
          key,
          // A file part's bytes are picked by the user; nothing to prefill.
          value: '',
          enabled: true,
          description: prop.description,
          type: 'file' as const,
        }
      : {
          id: uuidv4(),
          key,
          value: valueText(statedExample(prop)) || generateSimpleValue(prop),
          enabled: true,
          description: prop.description,
          type: 'text' as const,
        }
  );
}

function generateSimpleValue(schema: OpenAPISchema): string {
  if (schema.enum?.length) return valueText(schema.enum[0]);
  switch (schemaType(schema)) {
    case 'string':
      if (schema.format === 'date') return '2024-01-01';
      if (schema.format === 'date-time') return '2024-01-01T00:00:00Z';
      if (schema.format === 'email') return 'user@example.com';
      return '';
    case 'integer':
    case 'number':
      return '0';
    case 'boolean':
      return 'false';
    default:
      return '';
  }
}

/**
 * Deepest schema nesting an example is generated for. Deeper (non-cyclic)
 * schemas are truncated rather than producing a multi-megabyte body.
 */
const MAX_EXAMPLE_DEPTH = 32;

/**
 * Builds an example value from a (dereferenced) schema.
 *
 * Cycle detection tracks only the schemas on the *current* path: after
 * `SwaggerParser.dereference`, two sibling `$ref`s to the same component
 * are the same object, so a global ancestors set would hand the second one an
 * empty `{}`. A schema is only a cycle when it is its own ancestor.
 */
export function generateExampleFromSchema(
  schema: OpenAPISchema | undefined,
  schemas?: Record<string, OpenAPISchema>,
  ancestors: Set<OpenAPISchema> = new Set()
): unknown {
  if (!schema) return undefined;
  if (ancestors.has(schema)) return {};
  if (ancestors.size >= MAX_EXAMPLE_DEPTH) return undefined;
  ancestors.add(schema);
  try {
    return exampleForSchema(schema, schemas, ancestors);
  } finally {
    ancestors.delete(schema);
  }
}

function exampleForSchema(
  schema: OpenAPISchema,
  schemas: Record<string, OpenAPISchema> | undefined,
  ancestors: Set<OpenAPISchema>
): unknown {
  if (schema.$ref && schemas) {
    const refName = schema.$ref.split('/').pop();
    if (refName && Object.hasOwn(schemas, refName))
      return generateExampleFromSchema(schemas[refName], schemas, ancestors);
    return undefined;
  }

  const stated = statedExample(schema);
  if (stated !== undefined) return stated;

  // A schema's own keywords and each part it is composed of all apply at once.
  const branch = [schema.oneOf, schema.anyOf]
    .filter((options) => options?.length)
    .map((options) => options?.find((option) => schemaType(option) !== 'null') ?? options?.[0]);
  const parts = [...(schema.allOf ?? []), ...branch];
  if (parts.length === 0) return ownExample(schema, schemas, ancestors);

  const values = parts.map((part) => generateExampleFromSchema(part, schemas, ancestors));
  if (schema.properties) values.push(ownExample(schema, schemas, ancestors));
  const objects = values.filter(
    (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  );
  if (objects.length > 0) return Object.assign({}, ...objects);
  // `allOf: [{ $ref }]` is also how a spec puts a description on an enum.
  return values.find((value) => value !== undefined) ?? ownExample(schema, schemas, ancestors);
}

/** An example from a schema's own keywords, ignoring what it is composed of. */
function ownExample(
  schema: OpenAPISchema,
  schemas: Record<string, OpenAPISchema> | undefined,
  ancestors: Set<OpenAPISchema>
): unknown {
  if (schema.enum?.length) return schema.enum[0];
  switch (schemaType(schema)) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, prop]) => [
          key,
          generateExampleFromSchema(prop, schemas, ancestors),
        ])
      );
    case 'array':
      return schema.items ? [generateExampleFromSchema(schema.items, schemas, ancestors)] : [];
    case 'string':
      return STRING_EXAMPLES.get(schema.format ?? '') ?? 'string';
    case 'integer':
    case 'number':
      return schema.minimum ?? 0;
    case 'boolean':
      return false;
    case 'null':
      return null;
    default:
      return undefined;
  }
}

const STRING_EXAMPLES: ReadonlyMap<string, string> = new Map([
  ['date', '2024-01-01'],
  ['date-time', '2024-01-01T00:00:00Z'],
  ['email', 'user@example.com'],
  ['uuid', '00000000-0000-0000-0000-000000000000'],
  ['uri', 'https://example.com'],
  ['hostname', 'example.com'],
  ['ipv4', '192.168.1.1'],
  ['ipv6', '::1'],
]);
