import { redactTextCredentials } from '@shared/collections/postman/text-redaction';
import { isKnownHttpMethod, normalizeHttpMethod } from '@shared/protocol/http-method';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import { v4 as uuidv4 } from 'uuid';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  FormDataItem,
  HttpRequest,
  KeyValue,
} from '@/types';
import { fieldBodyItems } from './fieldBody';

/**
 * OpenAPI 3.0 path items only allow the fixed operation keys (get, put, post,
 * delete, options, head, patch, trace). Extension methods (#857) such as
 * PROPFIND or QUERY have no slot, so they are skipped and reported through
 * the optional `warnings` sink instead of emitting an invalid document.
 */
export function exportToOpenAPI(collection: Collection, warnings?: string[]): object {
  const paths: Record<string, Record<string, unknown>> = {};
  const servers = [...serversOf(collection.items, collection.variables)];

  function collectRequests(items: CollectionItem[]) {
    for (const item of items) {
      if (item.type === 'folder') {
        collectRequests(item.items || []);
      } else if (item.request?.type === 'http') {
        const req = item.request;
        const normalized = normalizeHttpMethod(req.method);
        if (!isKnownHttpMethod(normalized)) {
          warnings?.push(`OpenAPI 3.0 has no operation for ${normalized} — skipped "${item.name}"`);
          continue;
        }
        const pathKey = toOpenAPIPath(req.url, req.pathVariables);
        const method = normalized.toLowerCase();

        const pathItem = paths[pathKey] ?? {};
        paths[pathKey] = pathItem;
        if (pathItem[method]) {
          warnings?.push(
            `OpenAPI holds one ${normalized} per path: skipped "${item.name}", ${pathKey} is already described`
          );
          continue;
        }

        const parameters: unknown[] = [];

        // Path parameters from {param} placeholders
        const pathParams = pathKey.match(/\{([^}]+)\}/g)?.map((p) => p.slice(1, -1)) ?? [];
        for (const param of pathParams) {
          parameters.push({
            name: param,
            in: 'path',
            required: true,
            schema: { type: 'string' },
          });
        }

        // Query parameters
        req.params
          .filter((p) => p.enabled && p.key)
          .forEach((p) => {
            parameters.push({
              name: p.key,
              in: 'query',
              required: false,
              schema: { type: 'string' },
              example: rowExample(p),
              description: p.description,
            });
          });

        // Header parameters (excluding Authorization which goes in securitySchemes)
        req.headers
          .filter((h) => h.enabled && h.key && h.key.toLowerCase() !== 'authorization')
          .forEach((h) => {
            parameters.push({
              name: h.key,
              in: 'header',
              required: false,
              schema: { type: 'string' },
              example: rowExample(h),
            });
          });

        const rawOpId = item.name.replace(/\s+/g, '_').replace(/[^\w]/g, '');
        const operation: Record<string, unknown> = {
          operationId: rawOpId || uuidv4(),
          summary: item.name,
          parameters: parameters.length > 0 ? parameters : undefined,
          responses: {
            '200': { description: 'Successful response' },
            '400': { description: 'Bad request' },
            '401': { description: 'Unauthorized' },
            '500': { description: 'Internal server error' },
          },
        };

        // Request body
        const fields = fieldBodyItems(req.body)?.filter((f) => f.enabled && f.key);
        if (fields?.length) {
          operation['requestBody'] = {
            required: true,
            content: { [FIELD_BODY_MIME[req.body.type] ?? '']: { schema: fieldSchema(fields) } },
          };
        } else if (req.body.type !== 'none' && req.body.raw) {
          const mimeMap: Record<string, string> = {
            json: 'application/json',
            xml: 'application/xml',
            text: 'text/plain',
            'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
            'form-data': 'multipart/form-data',
            graphql: 'application/json',
          };
          const mime = mimeMap[req.body.type] ?? 'text/plain';
          let schema: Record<string, unknown> = { type: 'string' };
          let example: unknown = withoutTextSecrets(req.body.raw, req.body.type);
          if (req.body.type === 'json') {
            try {
              const value: unknown = JSON.parse(req.body.raw);
              schema = jsonToSchema(value);
              example = withoutSecretFields(value);
            } catch {
              // keep string schema
            }
          }
          operation['requestBody'] = {
            required: true,
            content: { [mime]: { schema, example } },
          };
        }

        // Security
        const security = authToOpenAPISecurity(req.auth);
        if (security) operation['security'] = [security];

        // Tools resolve a path against the first server, so name any other.
        const server = serverOf(req.url, collection.variables);
        if (server && server !== servers[0]) operation['servers'] = [{ url: server }];
        if (!server && servers[0]) {
          warnings?.push(
            `The server of "${item.name}" isn't known (its URL starts with a variable that has no address), so it is listed under ${servers[0]}`
          );
        }

        pathItem[method] = operation;
      }
    }
  }

  collectRequests(collection.items);

  return {
    openapi: '3.0.3',
    info: {
      title: collection.name,
      description: collection.description || '',
      version: '1.0.0',
    },
    servers:
      servers.length > 0 ? servers.map((url) => ({ url })) : [{ url: 'https://api.example.com' }],
    paths,
  };
}

/** Every server the collection's HTTP requests go to, in order of appearance. */
function serversOf(items: CollectionItem[], variables: Collection['variables']): Set<string> {
  const urls = items.flatMap((item) => {
    if (item.type === 'folder') return [...serversOf(item.items ?? [], variables)];
    const url = item.request?.type === 'http' && serverOf(item.request.url, variables);
    return url ? [url] : [];
  });
  return new Set(urls);
}

const FIELD_BODY_MIME: Partial<Record<HttpRequest['body']['type'], string>> = {
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
  'form-data': 'multipart/form-data',
};

/** A row's value as an example, unless it is a secret. */
function rowExample(row: KeyValue): string | undefined {
  return row.secret || isSecretFieldName(row.key) ? undefined : row.value || undefined;
}

/** The same shape with every value inside left out. */
function blanked(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (typeof value !== 'object' || value === null) return '';
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, blanked(field)]));
}

/** A JSON example without its credential-named fields, which the schema still lists. */
function withoutSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecretFields);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name, field]) => typeof field === 'object' || !isSecretFieldName(name))
      .map(([name, field]) => [
        name,
        isSecretFieldName(name) ? blanked(field) : withoutSecretFields(field),
      ])
  );
}

const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"`;
/** `"name":` in text that isn't valid JSON (an unquoted `{{variable}}`, say). */
const JSON_TEXT_NAME = new RegExp(String.raw`${JSON_STRING}\s*:\s*`, 'g');
/** One token of a JSON value; a variable reference is whole, not two brackets. */
const JSON_TEXT_TOKEN = new RegExp(
  String.raw`${JSON_STRING}|\{\{[^{}]*\}\}|[[\]{},]|[^"[\]{},]+|"`,
  'y'
);

/** Where the JSON-like value starting at `from` ends; the end of the text if it never does. */
function jsonTextValueEnd(text: string, from: number): number {
  let depth = 0;
  JSON_TEXT_TOKEN.lastIndex = from;
  for (let end = from; ; end = JSON_TEXT_TOKEN.lastIndex) {
    const token = JSON_TEXT_TOKEN.exec(text)?.[0];
    if (token === undefined) return text.length;
    const closes = token === ']' || token === '}';
    if (depth === 0 && (closes || token === ',')) return end;
    if (token === '[' || token === '{') depth++;
    else if (closes) depth--;
  }
}

/** JSON-like text with the value of every credential-named field blanked. */
function withoutJsonTextSecrets(text: string): string {
  let out = '';
  let done = 0;
  for (const match of text.matchAll(JSON_TEXT_NAME)) {
    const start = match.index + match[0].length;
    const name = match[0].slice(1, match[0].lastIndexOf('"'));
    if (match.index < done || !isSecretFieldName(name)) continue;
    out += `${text.slice(done, start)}""`;
    done = jsonTextValueEnd(text, start);
  }
  return out + text.slice(done);
}

/** A body kept as text, without the credentials it names. */
function withoutTextSecrets(raw: string, type: HttpRequest['body']['type']): string {
  // The first pair of a form body has no `?` or `&` to mark it as one.
  if (type === 'x-www-form-urlencoded') {
    return redactTextCredentials(`?${raw}`, undefined).slice(1);
  }
  return withoutJsonTextSecrets(redactTextCredentials(raw, undefined));
}

/** Form fields as an object schema; a name used twice becomes a list. */
function fieldSchema(fields: readonly FormDataItem[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const name of new Set(fields.map((f) => f.key))) {
    const rows = fields.filter((f) => f.key === name);
    const [first] = rows;
    const example = first && rowExample(first);
    const one =
      first?.type === 'file'
        ? { type: 'string', format: 'binary' }
        : { type: 'string', ...(example ? { example } : {}) };
    properties[name] = {
      ...(rows.length > 1 ? { type: 'array', items: one } : one),
      ...(first?.description ? { description: first.description } : {}),
    };
  }
  return { type: 'object', properties };
}

/** A URL that starts with a variable: `{{baseUrl}}/users`. */
const LEADING_VARIABLE = /^\{\{\s*([^{}]+?)\s*\}\}(?=[/?#]|$)/;

/**
 * The server a request goes to. A leading `{{baseUrl}}` stands for the collection
 * variable's value, base path included. Undefined when that isn't an absolute URL.
 */
function serverOf(url: string, variables: Collection['variables']): string | undefined {
  const base = LEADING_VARIABLE.exec(url)?.[1];
  const row = variables?.find((v) => v.enabled && !v.secret && v.key === base);
  const address = base === undefined ? url : (row?.value ?? '');
  if (!URL.canParse(address)) return undefined;
  const u = new URL(address);
  const path = base === undefined ? '' : u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${path}`;
}

function toOpenAPIPath(url: string, pathVariables: HttpRequest['pathVariables'] = []): string {
  const names = new Set(pathVariables.map((v) => v.key));
  // The origin, or the variable standing in for it, belongs in `servers`. Read from
  // the text: the URL class would percent-encode the braces of `{{id}}`.
  const path = (
    url
      .replace(LEADING_VARIABLE, '')
      .replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '')
      .split(/[?#]/, 1)[0] ?? ''
  )
    .replace(/\{\{\s*([^{}]+?)\s*\}\}/g, '{$1}')
    .replace(/\/:([^/]+)/g, (segment, name: string) => (names.has(name) ? `/{${name}}` : segment));
  return path.startsWith('/') ? path : `/${path}`;
}

function jsonToSchema(value: unknown): Record<string, unknown> {
  // OpenAPI 3.0 has no `null` type.
  if (value === null) return { nullable: true };
  if (Array.isArray(value)) {
    // Item type is inferred from the first element only — heterogeneous arrays will produce
    // an incomplete schema, which is acceptable for a best-effort export.
    return {
      type: 'array',
      items: value.length > 0 ? jsonToSchema(value[0]) : {},
    };
  }
  if (typeof value === 'object') {
    const properties: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      properties[k] = jsonToSchema(v);
    }
    return { type: 'object', properties };
  }
  return { type: typeof value };
}

function authToOpenAPISecurity(auth: AuthConfig): Record<string, string[]> | null {
  switch (auth.type) {
    case 'bearer':
    case 'oauth2':
      return { bearerAuth: [] };
    case 'basic':
      return { basicAuth: [] };
    case 'api-key':
      return { apiKey: [] };
    default:
      return null;
  }
}
