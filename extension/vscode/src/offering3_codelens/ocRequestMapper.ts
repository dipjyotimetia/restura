import { splitParams } from '../../../../shared/opencollection/key-value';
import {
  isOcRowEnabled,
  ocText,
  selectedOcVariant,
  specBodyToInternal,
} from '../../../../shared/opencollection/spec-body';
import type { FormField, ProxyBodyType } from '../../../../shared/protocol/body-builder';
import { applyPathVariables } from '../../../../shared/protocol/path-variables';
import { appendQueryPairs } from '../../../../shared/protocol/request-spec';
import type { ProtocolAuthConfig, RequestSpec } from '../../../../shared/protocol/types';
import { isRecord } from '../util/oc';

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

function enabledPairs(list: unknown, vars: Record<string, string>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list as NameValue[]) {
    if (!isRecord(raw)) continue;
    if (!isOcRowEnabled(raw)) continue;
    const name = resolveVars(ocText(raw.name), vars);
    if (name === '') continue;
    out.push([name, resolveVars(ocText(raw.value), vars)]);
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
function buildSpecBody(
  body: Record<string, unknown>,
  vars: Record<string, string>
): BuiltBody | null {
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
        .map((row) => ({ name: row.key, value: resolveVars(row.value, vars) })),
    };
  }
  return { bodyType: RAW_FORMAT_TO_BODY[type] ?? 'text', data: resolveVars(raw ?? '', vars) };
}

function buildBody(source: unknown, vars: Record<string, string>): BuiltBody {
  const body = selectedOcVariant(source, 'body');
  if (!isRecord(body)) return {};
  const spec = buildSpecBody(body, vars);
  if (spec) return spec;

  if (isRecord(body.raw)) {
    const raw = body.raw as { format?: string; value?: unknown };
    const bodyType = RAW_FORMAT_TO_BODY[raw.format ?? 'text'] ?? 'text';
    return { bodyType, data: resolveVars(asString(raw.value), vars) };
  }
  if (isRecord(body.graphql)) {
    return { bodyType: 'json', data: resolveVars(JSON.stringify(body.graphql), vars) };
  }
  if (isRecord(body.formUrlEncoded)) {
    const parts = (body.formUrlEncoded as { parts?: (NameValue & { key?: string })[] }).parts ?? [];
    const formData: FormField[] = parts
      // Restura's exports name a form row `key`.
      .map((p) => ({ ...p, name: p?.name ?? p?.key }))
      .filter((p) => isOcRowEnabled(p) && typeof p.name === 'string' && p.name !== '')
      .map((p) => ({ name: p.name as string, value: resolveVars(asString(p.value), vars) }));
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
  vars: Record<string, string>
): { wireAuth?: ProtocolAuthConfig; warnings: string[]; authHeaders?: string[] } {
  const warnings: string[] = [];
  if (!isRecord(auth) || typeof auth.type !== 'string' || auth.type === 'none') {
    return { warnings };
  }
  const v = (s: unknown): string => resolveVars(ocText(s), vars);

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
export function mapHttpElementToSpec(doc: unknown, vars: Record<string, string>): MappedRequest {
  if (!isRecord(doc) || !isRecord(doc.http)) {
    throw new Error('Not an HTTP request document');
  }
  const http = doc.http;
  if (typeof http.url !== 'string') {
    throw new Error('Request is missing http.url');
  }

  const warnings: string[] = [];
  const headers = Object.fromEntries(enabledPairs(http.headers, vars));
  // `type: path` rows fill `:name` segments of the URL; the rest are the query.
  const rows = Array.isArray(http.params) ? http.params : [];
  const { pathVariables } = splitParams(rows);
  const query = enabledPairs(
    rows.filter((row) => !isRecord(row) || row.type !== 'path'),
    vars
  );
  // Only an auth-added credential goes here; it is escaped in full.
  const params: Record<string, string> = {};

  const auth = applyAuth(http.auth, headers, params, vars);
  warnings.push(...auth.warnings);

  const built = buildBody(http.body, vars);
  if (built.warning) warnings.push(built.warning);

  const spec: RequestSpec = {
    // The spec makes the method optional; the app reads its absence as GET too.
    method: ocText(http.method) || 'GET',
    // Typed rows go in the URL as in the app: repeated names and `a,b` survive.
    url: appendQueryPairs(
      resolveVars(
        applyPathVariables(http.url, pathVariables, {
          resolve: (row) => resolveVars(asString(row.value), vars),
        }),
        vars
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
