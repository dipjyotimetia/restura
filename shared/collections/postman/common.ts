import { v4 as uuid } from 'uuid';
import { isConfiguredAuth } from '../../auth/inheritance';
import { checkHttpMethod } from '../../protocol/http-method';
import type { AuthConfig, HttpMethod, KeyValue, RequestSettingsOverride } from '../../types';
import { activeAuthBlock, authParamsV2, convertPostmanAuth, unmappedAuthRemainder } from './auth';
import { hasUnsupportedPostmanAuth } from './auth-guard';
import type { PostmanReportBuilder } from './report';
import type { PostmanSidecar } from './sidecar';

/**
 * Helpers shared by the Postman version front ends (`parse-v2.ts`,
 * `parse-v3.ts`). Input is untrusted, so everything reads from `unknown`.
 */

export interface ParseContext {
  report: PostmanReportBuilder;
  transformScript: (script: string) => string;
}

export type Raw = Record<string, unknown>;

export function isObj(v: unknown): v is Raw {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

export function description(v: unknown): string | undefined {
  if (typeof v === 'string') return v || undefined;
  if (isObj(v) && typeof v.content === 'string') return v.content;
  return undefined;
}

export function keyValue(row: Raw): KeyValue {
  const desc = description(row.description);
  return {
    id: uuid(),
    key: str(row.key),
    value: str(row.value),
    enabled: row.disabled !== true,
    // Always present (possibly undefined) for v2 parity; spread keeps the
    // shape sound under exactOptionalPropertyTypes.
    ...({ description: desc } as { description?: string }),
  };
}

/**
 * A secret variable row: value-less and flagged `secret`, plus a
 * `secret-variable` report entry naming the variable (the v3 path's rule,
 * `parse-v3-shared.ts` convertVariables). Postman vaults are never contacted
 * and a secret value never enters the typed model or a sidecar.
 */
export function secretKeyValue(row: Raw, ownerName: string, ctx: ParseContext): KeyValue {
  ctx.report.unmodelled('secret-variable', ownerName, str(row.key));
  return { ...keyValue({ ...row, value: '' }), secret: true };
}

/**
 * Maximum folder nesting accepted on import. Real collections are a handful of
 * levels deep; the cap turns a hostile/garbage deeply nested document into a
 * clear import error instead of unbounded recursion here and in every
 * recursive consumer downstream (store, redaction, runner).
 */
export const MAX_POSTMAN_NESTING_DEPTH = 64;

export interface AuthOutcome {
  /** undefined → inherit from the parent. */
  auth: AuthConfig | undefined;
  /**
   * Raw auth to keep in the sidecar (unsupported / approximated). For typed
   * (approximated) types only the UNMAPPED keys are kept — mapped credentials
   * live on the typed model and must not be duplicated (ADR-0007).
   */
  sidecarAuth?: Raw;
  /**
   * The Postman auth was an explicit `noauth` (#1232). Callers set
   * `_postman.noauth` so inheritance is cut and the send guard can tell it
   * apart from `inherit` (both are `{ type: 'none' }` in the typed model).
   */
  noauth?: true;
}

// THE "this node's Postman auth could not be imported" predicate lives with
// the send guard (kept free of this file's EOPT-unsafe helpers, so renderer
// code under `exactOptionalPropertyTypes` can import it); re-exported here
// for its existing importers.
export { hasUnsupportedPostmanAuth };

/**
 * What a child inherits from its parent: the nearest configured auth, or the
 * type of the nearest UNSUPPORTED auth that cut the chain (Postman would sign
 * with that type; Restura must not substitute a credential from further up).
 */
export interface InheritedPostmanAuth {
  auth?: AuthConfig;
  unsupported?: string;
}

/**
 * The inheritance a container (collection / folder) hands its children.
 * `node` is the container's imported auth plus its sidecar, as seen by
 * {@link hasUnsupportedPostmanAuth}.
 */
export function inheritFrom(
  node: { auth: AuthConfig | undefined; _postman: PostmanSidecar },
  parent: InheritedPostmanAuth
): InheritedPostmanAuth {
  const unsupported = hasUnsupportedPostmanAuth(node);
  if (unsupported) return { unsupported };
  // An explicit `noauth` cuts the chain too: its inheriting descendants get
  // `none`, never an ancestor's credential (the send guard then refuses them
  // while a configured auth sits above, see `auth-guard.ts`).
  if (node._postman.noauth === true) return {};
  if (isConfiguredAuth(node.auth)) return { auth: node.auth };
  return parent;
}

/**
 * Auth for a request that inherits (`auth` / `inherit` absent on it): `none`,
 * which every send path resolves to the nearest ancestor's auth, so editing the
 * collection's or folder's auth changes what the request sends. A copy of that
 * auth would go stale. An unsupported ancestor auth is reported by request name
 * (the send guard refuses such a request).
 */
export function inheritAuth(
  inherited: InheritedPostmanAuth,
  requestName: string,
  ctx: ParseContext
): AuthConfig {
  if (inherited.unsupported) ctx.report.unsupportedAuth(inherited.unsupported, requestName);
  return { type: 'none' };
}

/**
 * Map a v2-shaped Postman auth block (`{ type, [type]: params }`), reporting
 * losses. v3 callers convert `{ type, credentials }` into this shape first so
 * every sidecar auth bag has the one shape the redactor and the SecretRef
 * migration understand.
 */
export function convertAuthBlock(raw: Raw, ownerName: string, ctx: ParseContext): AuthOutcome {
  // Own-property lookup only: `type` is untrusted (`__proto__`, `constructor`).
  const { type, block } = activeAuthBlock(raw);
  const result = convertPostmanAuth(type, authParamsV2(block));
  switch (result.status) {
    case 'inherit':
      return { auth: undefined };
    case 'ok':
      return type === 'noauth' ? { auth: result.auth, noauth: true } : { auth: result.auth };
    case 'approximated':
      ctx.report.unmodelled(result.construct, ownerName);
      return { auth: result.auth, sidecarAuth: unmappedAuthRemainder(raw) };
    case 'unsupported':
      ctx.report.unsupportedAuth(result.authType, ownerName);
      return { auth: result.auth, sidecarAuth: unmappedAuthRemainder(raw) };
  }
}

/**
 * Mark an explicit Postman `noauth` on `sidecar` and, when a configured
 * ancestor auth would otherwise be substituted at send time, report it.
 */
export function markExplicitNoauth(
  authOut: AuthOutcome,
  sidecar: PostmanSidecar,
  inherited: InheritedPostmanAuth,
  ownerName: string,
  ctx: ParseContext
): void {
  if (!authOut.noauth) return;
  sidecar.noauth = true;
  reportExplicitNoauth(sidecar, inherited, ownerName, ctx);
}

/** Report a `_postman.noauth` owner when a configured ancestor auth sits above it. */
export function reportExplicitNoauth(
  sidecar: PostmanSidecar,
  inherited: InheritedPostmanAuth,
  ownerName: string,
  ctx: ParseContext
): void {
  if (sidecar.noauth === true && inherited.auth)
    ctx.report.unmodelled('explicit-noauth', ownerName);
}

/**
 * A row as URL text, as Restura sends it: `&` and `#` (and `=` in a key) are
 * escaped, or they would split the row in two or start the fragment. Everything
 * else, `{{var}}` included, is Postman's to encode. With the request's URL
 * encoding off (`encode: false`) the row goes out as typed.
 */
export function queryPair(key: string, value: string, encode: boolean, bareKey = false): string {
  const escapeText = (text: string) =>
    encode ? text.replace(/&/g, '%26').replace(/#/g, '%23') : text;
  const name = encode ? escapeText(key).replace(/=/g, '%3D') : key;
  return bareKey && value === '' ? name : `${name}=${escapeText(value)}`;
}

export function parseQueryString(qs: string): KeyValue[] {
  if (!qs) return [];
  return qs
    .split('&')
    .filter((part) => part.length > 0)
    .map((part) => {
      const eq = part.indexOf('=');
      return keyValue({
        key: eq === -1 ? part : part.slice(0, eq),
        value: eq === -1 ? '' : part.slice(eq + 1),
      });
    });
}

/**
 * Split a full URL into the base (fragment kept) and its query rows. Restura
 * keeps the query in the params table only — leaving it in the URL too would
 * send every param twice. `explicit` (a structured query table) wins over the
 * URL text. `transformBase` rewrites the path part (e.g. `:name` substitution).
 */
export function splitUrlQuery(
  full: string,
  explicit?: KeyValue[]
): { url: string; params: KeyValue[] } {
  const hash = full.indexOf('#');
  const fragment = hash === -1 ? '' : full.slice(hash);
  const beforeFragment = hash === -1 ? full : full.slice(0, hash);
  const q = beforeFragment.indexOf('?');
  const base = q === -1 ? beforeFragment : beforeFragment.slice(0, q);
  const params = explicit ?? parseQueryString(q === -1 ? '' : beforeFragment.slice(q + 1));
  return { url: base + fragment, params };
}

export function coerceMethod(
  raw: unknown,
  requestName: string,
  sidecar: PostmanSidecar,
  ctx: ParseContext
): HttpMethod {
  // The former SDK upper-cased every method on parse; keep that behaviour.
  const upper = (typeof raw === 'string' && raw.trim() ? raw : 'GET').trim().toUpperCase();
  const check = checkHttpMethod(upper);
  if (check.ok) return check.method;
  ctx.report.unsupportedMethod(upper, requestName);
  sidecar.method = raw;
  return 'GET';
}

/** A Postman variable row's name: v2.1 `key`, else v2.0 `id`. */
export function postmanVariableKey(row: Raw): string | undefined {
  if (typeof row.key === 'string') return row.key;
  return typeof row.id === 'string' ? row.id : undefined;
}

/**
 * Postman's `url.variable` (v2.x) / `pathVariables` (v3) → the request's
 * `pathVariables` rows. The URL keeps its `:name` segments: they substitute at
 * send time (`shared/protocol/path-variables.ts`) on every host, so nothing is
 * baked into the URL and the values stay editable. Value, description and
 * `disabled` are modelled; a secret row is imported value-less (ADR-0007). An
 * entry with no name is unmodellable: the whole raw list is kept in the
 * sidecar and the loss reported.
 */
export function importPathVariables(
  variables: unknown[],
  requestName: string,
  sidecar: PostmanSidecar,
  ctx: ParseContext
): KeyValue[] {
  const rows: KeyValue[] = [];
  let lossy = false;
  for (const v of variables) {
    // v2.0 names a variable by `id`; v2.1 by `key`.
    const key = isObj(v) ? postmanVariableKey(v) : undefined;
    if (!isObj(v) || key === undefined) {
      lossy = true;
      continue;
    }
    const named = { ...v, key };
    rows.push(
      v.type === 'secret' || v.secret === true
        ? secretKeyValue(named, requestName, ctx)
        : keyValue(named)
    );
  }
  if (lossy) {
    sidecar.urlVariable = variables;
    ctx.report.unmodelled('path-variables', requestName);
  }
  return rows;
}

/**
 * Postman request settings → Restura override. v3 `settings` and v2.x
 * `protocolProfileBehavior` use the same keys. Mapped settings are applied,
 * so weakening ones are reported as `security-downgrade`; `rest` holds the
 * keys with no Restura equivalent (undefined when none).
 */
export function mapPostmanSettings(
  raw: unknown,
  name: string,
  ctx: ParseContext
): { settings: RequestSettingsOverride | undefined; rest: Raw | undefined } | undefined {
  if (!isObj(raw)) return undefined;
  const s: RequestSettingsOverride = {};
  const rest: Raw = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'followRedirects' && typeof v === 'boolean') s.followRedirects = v;
    else if (k === 'maxRedirects' && typeof v === 'number') s.maxRedirects = v;
    else if (k === 'strictSSL' && typeof v === 'boolean') {
      s.verifySsl = v;
      if (!v)
        ctx.report.securityDowngrade('strictSSL', name, 'TLS certificate verification is off');
    } else if (k === 'followOriginalHttpMethod' && typeof v === 'boolean') {
      s.followOriginalMethod = v;
    } else if (k === 'followAuthorizationHeader' && typeof v === 'boolean') {
      s.followAuthHeader = v;
      if (v) {
        ctx.report.securityDowngrade(
          'followAuthorizationHeader',
          name,
          'the Authorization header is sent on cross-origin redirects'
        );
      }
    } else if (k === 'removeRefererHeaderOnRedirect' && typeof v === 'boolean') {
      s.stripReferer = v;
    } else if (k === 'disableUrlEncoding' && typeof v === 'boolean') {
      s.encodeUrlAutomatically = !v;
    } else if (k === 'disableCookies' && typeof v === 'boolean') {
      s.disableCookieJar = v;
    } else if (k === 'tlsPreferServerCiphers' && typeof v === 'boolean') {
      s.serverCipherOrder = v;
    } else if (
      k === 'tlsCipherSelection' &&
      Array.isArray(v) &&
      v.every((c) => typeof c === 'string')
    ) {
      s.cipherSuites = v.join(':');
      ctx.report.securityDowngrade(
        'tlsCipherSelection',
        name,
        'a custom TLS cipher list replaces the defaults'
      );
    } else if (k === 'protocolVersion' && (v === 'auto' || v === 'http1' || v === 'http2')) {
      if (v === 'http1') s.httpVersion = 'http1.1';
      else if (v === 'http2') s.httpVersion = 'http2';
    } else rest[k] = v;
  }
  return {
    settings: Object.keys(s).length > 0 ? s : undefined,
    rest: Object.keys(rest).length > 0 ? rest : undefined,
  };
}

/**
 * Postman's body languages without a Restura body type. They import as text, so
 * the Content-Type Postman derives from the language is kept as a header.
 */
const LANGUAGE_CONTENT_TYPE: Record<string, string> = {
  html: 'text/html',
  javascript: 'application/javascript',
};

/** `headers` with the Content-Type of a raw body's `language`, unless one is set. */
export function withLanguageContentType(headers: KeyValue[], language: unknown): KeyValue[] {
  const contentType =
    typeof language === 'string' && Object.hasOwn(LANGUAGE_CONTENT_TYPE, language)
      ? LANGUAGE_CONTENT_TYPE[language]
      : undefined;
  if (!contentType) return headers;
  if (headers.some((h) => h.enabled && h.key.trim().toLowerCase() === 'content-type')) {
    return headers;
  }
  return [...headers, { id: uuid(), key: 'Content-Type', value: contentType, enabled: true }];
}
