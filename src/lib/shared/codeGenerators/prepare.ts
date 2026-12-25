import { buildRequestBody } from '@shared/protocol/body-builder';
import { applyPathVariables } from '@shared/protocol/path-variables';
import {
  appendQueryPairs,
  applyBodyDefaultHeaders,
  collectEnabledHeaders,
  collectQueryPairs,
  mapProxyBodyType,
  mergeAuthHeaders,
  type QueryPair,
} from '@shared/protocol/request-spec';
import { splitUrlUserinfo } from '@shared/protocol/url-userinfo';
import { isExternalSecretRef, isSecretHandle, type SecretValue } from '@shared/secrets/secret-ref';
import type { AuthConfig, HttpRequest, RequestSettings } from '@/types';
import { serializeUrlEncoded } from '../urlEncodedBody';
import { maskField, maskFormText, maskHeader, maskText, maskUrl } from './maskCredentials';
import { type GenerateOptions, PROXY_PASSWORD_PLACEHOLDER } from './types';

/** A secret the renderer cannot (handle) or must not (external ref) resolve. */
const isOpaqueSecret = (value: SecretValue): boolean =>
  isSecretHandle(value) || isExternalSecretRef(value);

const BASIC_PLACEHOLDER = 'Basic <base64(username:password)>';
const API_KEY_PLACEHOLDER = '<api-key>';

export interface CodegenInput {
  request: HttpRequest;
  /** Effective auth (the request's own, or the folder/collection auth it inherits). */
  auth: AuthConfig;
  /** Variable values from every scope the request resolves against. */
  values: Record<string, string>;
  /** Variables whose values must not be printed (marked secret, or desktop handles). */
  secretNames: ReadonlySet<string>;
  /** Replace secrets and credentials with placeholders (default in the UI). */
  maskSecrets: boolean;
  /** Transport settings; the proxy password is masked here like any other secret. */
  settings?: RequestSettings;
  /**
   * Shapes a `graphql` body into the wire request (JSON envelope, or URL params
   * for GET) with the app's own builders. Injected so `src/lib/shared` does not
   * import the HTTP feature; `generateRequestCode` passes `shapeGraphQLBody`.
   * Its text is already resolved and is never resolved again.
   */
  shapeGraphQL?: (
    request: HttpRequest,
    resolve: (text: string) => string
  ) =>
    | {
        request: HttpRequest;
        builtParams: ReadonlySet<HttpRequest['params'][number]>;
      }
    | undefined;
}

/**
 * Turn a request into resolved generator inputs: substitute variables from all
 * scopes, fold auth into headers/params, expand form-data, and collect notes
 * for anything a snippet can't reproduce. Secrets are never resolved from
 * desktop handles (the renderer never has them) and are masked on request.
 */
export function prepareCodegen(input: CodegenInput): GenerateOptions & { notes: string[] } {
  const { auth, values, secretNames, maskSecrets } = input;
  // Own-property lookup: `name in values` would resolve `{{constructor}}` to
  // Object.prototype's function source.
  const hasValue = (name: string): boolean => Object.hasOwn(values, name);
  const notes: string[] = [];
  const dynamics = new Set<string>();

  const resolve = (text: string): string =>
    text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (token, name: string) => {
      if (name.startsWith('$') && !hasValue(name)) dynamics.add(token);
      if (secretNames.has(name) && (maskSecrets || !hasValue(name))) return token;
      return hasValue(name) ? (values[name] ?? token) : token;
    });

  // A GraphQL body is sent as a JSON envelope (or URL params for GET), never as
  // the raw query text: shape it first, exactly like the app's send path.
  let shaped: ReturnType<NonNullable<CodegenInput['shapeGraphQL']>>;
  try {
    shaped = input.shapeGraphQL?.(input.request, resolve);
  } catch (err) {
    notes.push(
      `The GraphQL request could not be shaped (${err instanceof Error ? err.message : String(err)}); the body shown is the raw operation.`
    );
  }
  const request = shaped?.request ?? input.request;
  const builtParams = shaped?.builtParams;

  // Names resolve like values, and repeated headers combine, as in the app.
  const resolvedHeaders = collectEnabledHeaders(
    request.headers.map((h) => ({ ...h, key: resolve(h.key) })),
    (h) => (maskSecrets ? maskHeader(h.key, resolve(h.value)) : resolve(h.value))
  );
  // Ordered pairs: repeated keys survive, and values go out as typed (rows the
  // app built itself, e.g. GraphQL GET params, are already resolved and are
  // fully percent-encoded, like the real send).
  const queryPairs: QueryPair[] = request.params.flatMap((p) =>
    collectQueryPairs(
      builtParams?.has(p) ? [p] : [{ ...p, key: resolve(p.key), value: resolve(p.value) }],
      (row) => (maskSecrets ? maskField(row.key, row.value) : row.value)
    )
  );

  const secret = (value: SecretValue | undefined, placeholder: string): string => {
    if (value === undefined) return '';
    if (isOpaqueSecret(value) || maskSecrets) return placeholder;
    return resolve(typeof value === 'string' ? value : value.kind === 'inline' ? value.value : '');
  };
  const hasHeader = (name: string) =>
    Object.keys(resolvedHeaders).some((k) => k.toLowerCase() === name.toLowerCase());
  // Auth replaces a header row of the same name, as it does on a send. An auth
  // that is not filled in yet leaves the row alone.
  const setAuthHeader = (name: string, value: string, filledIn: boolean) => {
    if (filledIn || !hasHeader(name)) mergeAuthHeaders(resolvedHeaders, { [name]: value });
  };

  switch (auth.type) {
    case 'basic': {
      const user = resolve(auth.basic?.username ?? '');
      const password = auth.basic?.password;
      const masked = maskSecrets || (password !== undefined && isOpaqueSecret(password));
      setAuthHeader(
        'Authorization',
        masked ? BASIC_PLACEHOLDER : `Basic ${toBase64(`${user}:${secret(password, '')}`)}`,
        Boolean(user || password)
      );
      break;
    }
    case 'bearer':
      setAuthHeader(
        'Authorization',
        `Bearer ${secret(auth.bearer?.token, '<token>')}`,
        Boolean(auth.bearer?.token)
      );
      break;
    case 'oauth2':
      if (auth.oauth2?.accessToken) {
        const type = auth.oauth2.tokenType || 'Bearer';
        const token = secret(auth.oauth2.accessToken, '<access-token>');
        setAuthHeader('Authorization', `${type} ${token}`, true);
      } else {
        notes.push('OAuth 2.0 has no access token yet; fetch one and add an Authorization header.');
      }
      break;
    case 'api-key': {
      const key = resolve(auth.apiKey?.key ?? '');
      if (key) {
        const value = secret(auth.apiKey?.value, API_KEY_PLACEHOLDER);
        // A key is data, not typed query text: `+`, `=` and spaces are escaped.
        if (auth.apiKey?.in === 'query') {
          queryPairs.push([key, value, value !== API_KEY_PLACEHOLDER]);
        } else setAuthHeader(key, value, Boolean(auth.apiKey?.value));
      }
      break;
    }
    case 'digest':
    case 'ntlm':
    case 'aws-signature':
    case 'oauth1':
    case 'wsse':
      notes.push(
        `${AUTH_LABELS[auth.type]} auth is computed per request (challenge or signature) and isn't included. Configure it in your HTTP client.`
      );
      break;
    default:
      break;
  }

  const body = request.body;
  const fieldValue = (f: { key: string; value: string }) =>
    maskSecrets ? maskField(resolve(f.key), resolve(f.value)) : resolve(f.value);
  const formData =
    body.type === 'form-data'
      ? (body.formData ?? [])
          .filter((f) => f.enabled && f.key)
          .map((f) =>
            f.type === 'file'
              ? {
                  key: resolve(f.key),
                  value: f.fileName || 'file',
                  type: 'file' as const,
                  ...(f.contentType ? { contentType: f.contentType } : {}),
                }
              : { key: resolve(f.key), value: fieldValue(f), type: 'text' as const }
          )
      : undefined;
  if (body.type === 'binary')
    notes.push('The binary body isn’t included; attach the file in your client.');

  // Imported urlencoded bodies carry fields rather than a raw string; the
  // app sends those fields, so the snippet does too.
  const urlEncodedFields =
    body.type === 'x-www-form-urlencoded'
      ? (body.formData ?? []).filter((f) => f.enabled && f.key && f.type !== 'file')
      : [];
  const plainRaw =
    shaped && body.type !== 'binary'
      ? body.raw
      : urlEncodedFields.length > 0
        ? serializeUrlEncoded(
            urlEncodedFields.map((f) => ({ key: resolve(f.key), value: resolve(f.value) }))
          )
        : body.raw !== undefined
          ? resolve(body.raw)
          : undefined;
  const maskBody = body.type === 'x-www-form-urlencoded' ? maskFormText : maskText;
  const raw =
    maskSecrets && plainRaw !== undefined && body.type !== 'binary' ? maskBody(plainRaw) : plainRaw;
  const resolvedRequest: HttpRequest =
    raw !== undefined && body.type !== 'binary' ? { ...request, body: { ...body, raw } } : request;

  // Match the app's default Content-Type for the body (unless one is set):
  // the same body builder + defaults the transports use. Without it curl
  // `--data-raw` would label JSON/text as form-urlencoded, fetch as text/plain.
  // Multipart is left to each client (it owns the boundary); binary isn't emitted.
  const proxyBodyType = mapProxyBodyType(body.type);
  if (
    raw &&
    proxyBodyType !== 'form-data' &&
    proxyBodyType !== 'binary' &&
    !hasHeader('Content-Type')
  ) {
    const { contentType } = buildRequestBody({ bodyType: proxyBodyType, data: raw });
    if (contentType) resolvedHeaders['Content-Type'] = contentType;
  }
  applyBodyDefaultHeaders(body.type, resolvedHeaders);

  // `user:pass@` in the URL goes out as a Basic header (http-proxy does the same);
  // fetch refuses such a URL and Net::HTTP drops it without a word.
  let requestUrl = resolve(request.url);
  const userinfo = splitUrlUserinfo(requestUrl);
  if (userinfo) {
    requestUrl = userinfo.url;
    if (auth.type === 'none' && !hasHeader('Authorization')) {
      const credentials = `${userinfo.username}:${userinfo.password}`;
      resolvedHeaders.Authorization =
        maskSecrets || credentials.includes('{{')
          ? BASIC_PLACEHOLDER
          : `Basic ${toBase64(credentials)}`;
    }
  }
  if (dynamics.size > 0) {
    notes.push(
      `${[...dynamics].join(', ')}: Restura fills this in when it sends the request. Put a value there.`
    );
  }

  const settings = input.settings ? withMaskedProxyPassword(input.settings, secret) : undefined;

  return {
    request: resolvedRequest,
    // `:name` segments as the app sends them (shared rule); a masked or
    // unavailable secret stays a readable `{{name}}` reference.
    //
    // The query rows are folded into the URL, in order and as typed (the same
    // `appendQueryPairs` the send path uses), so repeated keys and values typed
    // as-is are not re-encoded by a generator's own params helper.
    resolvedUrl: unbraceVariables(
      appendQueryPairs(
        applyPathVariables(maskSecrets ? maskUrl(requestUrl) : requestUrl, request.pathVariables, {
          resolve: (row) => resolve(row.value),
          encode: request.settings?.encodeUrlAutomatically !== false,
          keepToken: (name) => secretNames.has(name),
        }),
        queryPairs,
        { encode: (input.settings ?? request.settings)?.encodeUrlAutomatically !== false }
      )
    ),
    resolvedHeaders,
    resolvedParams: {},
    ...(formData ? { formData } : {}),
    ...(settings ? { settings } : {}),
    notes,
  };
}

/** Keep `{{var}}` references readable: query escaping turns the braces into %7B%7B…%7D%7D. */
export const unbraceVariables = (url: string): string =>
  url.replace(/%7B%7B(.*?)%7D%7D/gi, (match, name: string) => {
    try {
      return `{{${decodeURIComponent(name)}}}`;
    } catch {
      return match;
    }
  });

/**
 * Settings with the proxy password run through the same secret policy as
 * auth: a placeholder when masking (or for a handle/external ref), otherwise
 * the resolved plaintext. Generators percent-encode it when building a URL.
 */
function withMaskedProxyPassword(
  settings: RequestSettings,
  secret: (value: SecretValue | undefined, placeholder: string) => string
): RequestSettings {
  const proxy = settings.proxy;
  if (!proxy?.auth) return settings;
  return {
    ...settings,
    proxy: {
      ...proxy,
      auth: { ...proxy.auth, password: secret(proxy.auth.password, PROXY_PASSWORD_PLACEHOLDER) },
    },
  };
}

const AUTH_LABELS: Record<string, string> = {
  digest: 'Digest',
  ntlm: 'NTLM',
  'aws-signature': 'AWS Signature v4',
  oauth1: 'OAuth 1.0',
  wsse: 'WSSE',
};

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const COMMENT_PREFIX: Record<string, string> = {
  curl: '#',
  python: '#',
  ruby: '#',
  javascript: '//',
  nodejs: '//',
  go: '//',
  php: '//',
};

/** Prepend notes as comments in the target language's syntax. */
export function withNotes(code: string, language: string, notes: readonly string[]): string {
  if (notes.length === 0) return code;
  const prefix = COMMENT_PREFIX[language] ?? '//';
  const block = notes.map((n) => `${prefix} Note: ${n}`).join('\n');
  // PHP comments must sit inside the <?php block.
  if (code.startsWith('<?php\n')) return `<?php\n${block}\n${code.slice(6)}`;
  return `${block}\n${code}`;
}

/** Languages whose generator emits multipart bodies from `formData`. */
export const FORM_DATA_LANGUAGES: ReadonlySet<string> = new Set(['curl', 'python', 'javascript']);
