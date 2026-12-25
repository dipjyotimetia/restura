import { dropRepeatedQuery } from '../../../../shared/collections/query-rows';
import { buildGraphQLWireRequest, graphqlEnvelopeFromBody } from '../../../../shared/graphql/wire';
import { graphqlMethodFromOC } from '../../../../shared/opencollection/graphql-item';
import {
  kvListToInternal,
  kvToInternal,
  splitParams,
} from '../../../../shared/opencollection/key-value';
import {
  isOcRowEnabled,
  ocText,
  selectedOcVariant,
  specBodyToInternal,
} from '../../../../shared/opencollection/spec-body';
import type { FormField, ProxyBodyType } from '../../../../shared/protocol/body-builder';
import { applyPathVariables } from '../../../../shared/protocol/path-variables';
import { appendQueryPairs, type QueryPair } from '../../../../shared/protocol/request-spec';
import type { ProtocolAuthConfig, RequestSpec } from '../../../../shared/protocol/types';
import { isRecord } from '../util/oc';
import { isOwnOcAuth, type RequestContext } from '../workspace/requestContext';

export interface MappedRequest {
  spec: RequestSpec;
  /** Non-fatal limitations (e.g. an unsupported auth/body shape) to surface. */
  warnings: string[];
}

interface NameValue {
  name?: string;
  value?: string;
  enabled?: boolean;
  disabled?: boolean;
}

/** Coerce a parsed-YAML scalar to a string. Guards against non-string body /
 *  field values (e.g. an unquoted YAML number) reaching `String.prototype`. */
function asString(v: unknown): string {
  if (v == null) return '';
  return typeof v === 'string' ? v : String(v);
}

/** Substitute `{{ key }}` references using the provided variable map. The key
 *  grammar matches the app's interpolation (any chars except `}`), so names
 *  with spaces/`$`/etc. resolve. Unknown references are left intact (the
 *  request will surface the failure). */
export function resolveVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, key: string) =>
    Object.hasOwn(vars, key) ? vars[key]! : match
  );
}

/** The variables, and the names that had no value where they were used. */
interface Scope {
  vars: Record<string, string>;
  missing: Set<string>;
}

/** `resolveVars`, noting what is left: once encoded, a reference can't be found again. */
function resolve(text: string, scope: Scope): string {
  const out = resolveVars(text, scope.vars);
  for (const [, name = ''] of out.matchAll(/\{\{\s*([^{}"\\]+?)\s*\}\}/g)) scope.missing.add(name);
  return out;
}

function enabledPairs(list: unknown, scope: Scope): QueryPair[] {
  const out: QueryPair[] = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list as NameValue[]) {
    if (!isRecord(raw)) continue;
    if (!isOcRowEnabled(raw)) continue;
    if (raw.encodeFully === true) {
      // A finished value from `graphqlAsHttp`, not text the user typed.
      out.push([ocText(raw.name), ocText(raw.value), true]);
      continue;
    }
    const name = resolve(ocText(raw.name), scope);
    if (name === '') continue;
    out.push([name, resolve(ocText(raw.value), scope)]);
  }
  return out;
}

interface BuiltBody {
  bodyType?: ProxyBodyType;
  data?: string;
  formData?: FormField[];
  warning?: string;
}

const RAW_FORMAT_TO_BODY: Record<string, ProxyBodyType> = {
  json: 'json',
  text: 'text',
  graphql: 'json',
  xml: 'raw',
  binary: 'binary',
};

const MULTIPART_WARNING = 'multipart/form-data bodies are not supported by Send yet; body omitted.';

/** A spec-shaped `{ type, data }` body, the form Bruno writes; null for any other shape. */
function buildSpecBody(body: Record<string, unknown>, scope: Scope): BuiltBody | null {
  const spec = specBodyToInternal(body);
  if (!spec) return null;
  const { type, raw, formData } = spec.body;
  if (type === 'form-data') return { warning: MULTIPART_WARNING };
  if (type === 'binary') return { warning: 'File bodies are not supported by Send; body omitted.' };
  if (type === 'x-www-form-urlencoded') {
    return {
      bodyType: 'form-urlencoded',
      formData: (formData ?? [])
        .filter((row) => row.enabled)
        .map((row) => ({ name: row.key, value: resolve(row.value, scope) })),
    };
  }
  return { bodyType: RAW_FORMAT_TO_BODY[type] ?? 'text', data: resolve(raw ?? '', scope) };
}

function buildBody(source: unknown, scope: Scope): BuiltBody {
  const body = selectedOcVariant(source, 'body');
  if (!isRecord(body)) return {};
  const spec = buildSpecBody(body, scope);
  if (spec) return spec;

  if (isRecord(body.raw)) {
    const raw = body.raw as { format?: string; value?: unknown; resolved?: boolean };
    const bodyType = RAW_FORMAT_TO_BODY[raw.format ?? 'text'] ?? 'text';
    // `graphqlAsHttp` hands over finished JSON; a value put in again would not be escaped.
    const data = asString(raw.value);
    return { bodyType, data: raw.resolved === true ? data : resolve(data, scope) };
  }
  if (isRecord(body.graphql)) {
    return { bodyType: 'json', data: resolve(JSON.stringify(body.graphql), scope) };
  }
  if (isRecord(body.formUrlEncoded)) {
    const parts = (body.formUrlEncoded as { parts?: (NameValue & { key?: string })[] }).parts ?? [];
    const formData: FormField[] = parts
      // Restura's exports name a form row `key`.
      .map((p) => ({ ...p, name: p?.name ?? p?.key }))
      .filter((p) => isOcRowEnabled(p) && typeof p.name === 'string' && p.name !== '')
      .map((p) => ({ name: p.name as string, value: resolve(asString(p.value), scope) }));
    return { bodyType: 'form-urlencoded', formData };
  }
  if (isRecord(body.multipartForm)) {
    return { warning: MULTIPART_WARNING };
  }
  return { warning: 'Unrecognized body shape; body omitted.' };
}

/** Apply header/query auth that doesn't need wire signing; return the
 *  `ProtocolAuthConfig` for executeHttpProxy plus warnings. Header/query
 *  schemes go as the bare type (the shared core applies nothing for them) so
 *  the core knows auth is configured and leaves `user:pass@` in the URL out of
 *  `Authorization`, as the app does. */
function applyAuth(
  auth: unknown,
  headers: Record<string, string>,
  params: Record<string, string>,
  scope: Scope
): { wireAuth?: ProtocolAuthConfig; warnings: string[]; authHeaders?: string[] } {
  const warnings: string[] = [];
  if (!isRecord(auth) || typeof auth.type !== 'string' || auth.type === 'none') {
    return { warnings };
  }
  const v = (s: unknown): string => resolve(ocText(s), scope);

  switch (auth.type) {
    case 'basic': {
      const token = Buffer.from(`${v(auth.username)}:${v(auth.password)}`).toString('base64');
      headers['Authorization'] = `Basic ${token}`;
      return { warnings, wireAuth: { type: 'basic' } };
    }
    case 'bearer':
      headers['Authorization'] = `Bearer ${v(auth.token)}`;
      return { warnings, wireAuth: { type: 'bearer' } };
    case 'apikey': {
      const key = v(auth.key);
      const value = v(auth.value);
      if (auth.placement === 'query') params[key] = value;
      else headers[key] = value;
      const wireAuth: ProtocolAuthConfig = { type: 'api-key' };
      return auth.placement === 'query'
        ? { warnings, wireAuth }
        : { warnings, wireAuth, authHeaders: [key] };
    }
    case 'awsv4':
      return {
        warnings,
        wireAuth: {
          type: 'aws-signature',
          awsSignature: {
            accessKey: v(auth.accessKeyId),
            secretKey: v(auth.secretAccessKey),
            ...(auth.sessionToken ? { sessionToken: v(auth.sessionToken) } : {}),
            region: v(auth.region),
            service: v(auth.service),
          },
        },
      };
    case 'oauth1':
      return {
        warnings,
        wireAuth: {
          type: 'oauth1',
          oauth1: {
            consumerKey: v(auth.consumerKey),
            consumerSecret: v(auth.consumerSecret),
            ...(auth.accessToken ? { accessToken: v(auth.accessToken) } : {}),
            ...(auth.accessTokenSecret ? { accessTokenSecret: v(auth.accessTokenSecret) } : {}),
          },
        },
      };
    case 'wsse':
      return {
        warnings,
        wireAuth: {
          type: 'wsse',
          wsse: { username: v(auth.username), password: v(auth.password) },
        },
      };
    default:
      warnings.push(`Auth type '${auth.type}' is not supported by Send; sending without auth.`);
      return { warnings };
  }
}

/**
 * Map a parsed OpenCollection request document (`{ info, http, ... }`) to a
 * shared-protocol `RequestSpec`. Pure + vscode-free for unit testing. Throws if
 * the document isn't an http request with a url.
 */
export function mapHttpElementToSpec(
  doc: unknown,
  vars: Record<string, string>,
  missing: Set<string> = new Set()
): MappedRequest {
  const scope: Scope = { vars, missing };
  if (!isRecord(doc) || !isRecord(doc.http)) {
    throw new Error('Not an HTTP request document');
  }
  const http = doc.http;
  if (typeof http.url !== 'string') {
    throw new Error('Request is missing http.url');
  }

  const warnings: string[] = [];
  const headers = Object.fromEntries(
    enabledPairs(http.headers, scope).map(([name, value]) => [name, value])
  );
  // `type: path` rows fill `:name` segments of the URL; the rest are the query.
  const rows = Array.isArray(http.params) ? http.params : [];
  const { pathVariables } = splitParams(http.url, rows);
  const queryRows = rows.filter((row) => !isRecord(row) || row.type !== 'path');
  // Bruno writes the query in the URL and in the rows; it is sent once.
  const once = dropRepeatedQuery(http.url, queryRows.map(kvToInternal));
  const query = enabledPairs(
    queryRows.map((row, i) => (isRecord(row) ? { ...row, value: once.params[i]?.value } : row)),
    scope
  );
  // Only an auth-added credential goes here; it is escaped in full.
  const params: Record<string, string> = {};

  const auth = applyAuth(http.auth, headers, params, scope);
  warnings.push(...auth.warnings);

  const built = buildBody(http.body, scope);
  if (built.warning) warnings.push(built.warning);

  const spec: RequestSpec = {
    // The spec makes the method optional; the app reads its absence as GET too.
    method: ocText(http.method) || 'GET',
    // Typed rows go in the URL as in the app: repeated names and `a,b` survive.
    url: appendQueryPairs(
      resolve(
        applyPathVariables(once.url, pathVariables, {
          resolve: (row) => resolve(asString(row.value), scope),
        }),
        scope
      ),
      // As in the app, a query-placed credential replaces a typed row of its name.
      query.filter(([name]) => !Object.hasOwn(params, name))
    ),
    headers,
    params,
    ...(built.bodyType ? { bodyType: built.bodyType } : {}),
    ...(built.data !== undefined ? { data: built.data } : {}),
    ...(built.formData ? { formData: built.formData } : {}),
    ...(auth.wireAuth ? { auth: auth.wireAuth } : {}),
    ...(auth.authHeaders ? { redirectPolicy: { stripOnOriginChange: auth.authHeaders } } : {}),
  };

  return { spec, warnings };
}

/**
 * A GraphQL request as the HTTP request it is sent as, built by the same shared
 * code as the app: operation name, Accept, and a GET's URL parameters.
 */
function graphqlAsHttp(graphql: Record<string, unknown>, scope: Scope): Record<string, unknown> {
  const nested = selectedOcVariant(graphql.body, 'body');
  const source = isRecord(nested) ? { ...nested, ...graphql } : graphql;
  const { variables } = source;
  // The variables are JSON, so a value put inside one of its strings is escaped.
  const jsonVars = Object.fromEntries(
    Object.entries(scope.vars).map(([name, value]) => [name, JSON.stringify(value).slice(1, -1)])
  );
  const variablesText =
    variables === undefined || typeof variables === 'string'
      ? variables
      : JSON.stringify(variables);
  const body = {
    type: 'graphql' as const,
    raw: resolve(asString(source.query), scope),
    ...(variablesText
      ? { graphqlVariables: resolve(variablesText, { ...scope, vars: jsonVars }) }
      : {}),
  };
  const wire = buildGraphQLWireRequest(
    {
      id: '',
      name: '',
      type: 'http',
      method: graphqlMethodFromOC(graphql.method),
      url: '',
      headers: kvListToInternal(graphql.headers),
      params: [],
      body,
      auth: { type: 'none' },
    },
    graphqlEnvelopeFromBody(body)
  );
  if (!wire.ok) throw new Error(wire.error);
  const { method, headers, params } = wire.request;
  const rows = (list: typeof params) => list.map(({ key, ...row }) => ({ ...row, name: key }));
  return {
    method,
    url: graphql.url,
    auth: graphql.auth,
    headers: rows(headers),
    params: [...(Array.isArray(graphql.params) ? graphql.params : []), ...rows(params)],
    ...(wire.request.body.type === 'json'
      ? { body: { raw: { format: 'json', value: wire.request.body.raw, resolved: true } } }
      : {}),
  };
}

/**
 * Map an HTTP or GraphQL request document to what Send puts on the wire, with
 * the auth it inherits and a warning for each variable that has no value.
 */
export function mapRequestToSpec(doc: unknown, context: RequestContext): MappedRequest {
  if (!isRecord(doc)) throw new Error('Not a request document');
  const { vars, inheritedAuth } = context;
  const missing = new Set<string>();
  const source = isRecord(doc.graphql) ? graphqlAsHttp(doc.graphql, { vars, missing }) : doc.http;
  if (!isRecord(source)) throw new Error('Send supports HTTP and GraphQL requests');
  const auth = isOwnOcAuth(source.auth) ? source.auth : inheritedAuth;
  if (isRecord(auth) && auth.type === 'none' && typeof auth.unsupported === 'string') {
    throw new Error(
      `Not sent: auth type "${auth.unsupported}" is not supported by Restura. Set a supported auth on the request or its folder.`
    );
  }
  const mapped = mapHttpElementToSpec({ http: { ...source, auth } }, vars, missing);
  if (missing.size > 0) {
    mapped.warnings.push(
      `No value for ${[...missing].map((name) => `{{${name}}}`).join(', ')}. Set it in the collection's environment or in the restura.env file.`
    );
  }
  return mapped;
}
