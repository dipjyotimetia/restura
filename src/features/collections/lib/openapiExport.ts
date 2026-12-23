import { isKnownHttpMethod, normalizeHttpMethod } from '@shared/protocol/http-method';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import { v4 as uuidv4 } from 'uuid';
import type { AuthConfig, Collection, CollectionItem, FormDataItem, HttpRequest } from '@/types';
import { fieldBodyItems } from './fieldBody';

/**
 * OpenAPI 3.0 path items only allow the fixed operation keys (get, put, post,
 * delete, options, head, patch, trace). Extension methods (#857) such as
 * PROPFIND or QUERY have no slot, so they are skipped and reported through
 * the optional `warnings` sink instead of emitting an invalid document.
 */
export function exportToOpenAPI(collection: Collection, warnings?: string[]): object {
  const paths: Record<string, Record<string, unknown>> = {};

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
              example: p.value || undefined,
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
              example: h.value || undefined,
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
          let example: unknown = req.body.raw;
          if (req.body.type === 'json') {
            try {
              example = JSON.parse(req.body.raw);
              schema = jsonToSchema(example);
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

        pathItem[method] = operation;
      }
    }
  }

  collectRequests(collection.items);

  // Collect unique base URLs for servers
  const urls = new Set<string>();
  function extractUrls(items: CollectionItem[]) {
    for (const item of items) {
      if (item.type === 'folder') extractUrls(item.items || []);
      else if (item.request?.type === 'http') {
        try {
          urls.add(serverOf(item.request.url, collection.variables));
        } catch {
          // invalid URL
        }
      }
    }
  }
  extractUrls(collection.items);

  return {
    openapi: '3.0.3',
    info: {
      title: collection.name,
      description: collection.description || '',
      version: '1.0.0',
    },
    servers:
      urls.size > 0
        ? Array.from(urls).map((url) => ({ url }))
        : [{ url: 'https://api.example.com' }],
    paths,
  };
}

const FIELD_BODY_MIME: Partial<Record<HttpRequest['body']['type'], string>> = {
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
  'form-data': 'multipart/form-data',
};

/** Form fields as an object schema; a name used twice becomes a list. */
function fieldSchema(fields: readonly FormDataItem[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const name of new Set(fields.map((f) => f.key))) {
    const rows = fields.filter((f) => f.key === name);
    const [first] = rows;
    const one =
      first?.type === 'file'
        ? { type: 'string', format: 'binary' }
        : {
            type: 'string',
            ...(first?.value && !isSecretFieldName(name) ? { example: first.value } : {}),
          };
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
 * variable's value, base path included. Throws when that isn't an absolute URL.
 */
function serverOf(url: string, variables: Collection['variables']): string {
  const base = LEADING_VARIABLE.exec(url)?.[1];
  if (base === undefined) {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  }
  const row = variables?.find((v) => v.enabled && !v.secret && v.key === base);
  const u = new URL(row?.value ?? '');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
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
