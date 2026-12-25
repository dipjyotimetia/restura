import { isInlineSecretRef } from '@shared/secrets/secret-ref';
import { isManualProxyType } from '@shared/types/security';
import type { HttpRequest, ProxyConfig, RequestSettings } from '@/types';
import { prettyPrintJsonLossless } from '../losslessJson';

export interface GenerateOptions {
  request: HttpRequest;
  resolvedUrl: string;
  resolvedHeaders: Record<string, string>;
  resolvedParams: Record<string, string>;
  settings?: RequestSettings;
  /** Multipart fields for a form-data body (files carry their file name). */
  formData?: Array<{ key: string; value: string; type: 'text' | 'file'; contentType?: string }>;
}

/** Printed instead of a proxy password that is masked or held as a handle/external ref. */
export const PROXY_PASSWORD_PLACEHOLDER = '<proxy-password>';

/**
 * Proxy credentials a snippet may print: the username, and the password as
 * plaintext only when it is a plain/inline value — a desktop handle or an
 * external reference never resolves in the renderer, so it becomes the
 * placeholder. Null when the proxy carries no usable credentials.
 */
export function proxyCredentials(
  proxy: ProxyConfig
): { username: string; password: string } | null {
  const auth = proxy.auth;
  if (!auth?.username) return null;
  const password =
    typeof auth.password === 'string'
      ? auth.password
      : isInlineSecretRef(auth.password)
        ? auth.password.value
        : PROXY_PASSWORD_PLACEHOLDER;
  return password ? { username: auth.username, password } : null;
}

/** The proxy a snippet can name; an automatic one depends on the machine that runs it. */
export function snippetProxy(proxy: ProxyConfig | undefined): ProxyConfig | undefined {
  return proxy?.enabled && proxy.host && isManualProxyType(proxy.type) ? proxy : undefined;
}

/**
 * `scheme://user:pass@host:port` with percent-encoded credentials so `@ : /`
 * in a password cannot break the URL. The masked placeholder stays readable.
 */
export function proxyUrlOf(proxy: ProxyConfig): string {
  const creds = proxyCredentials(proxy);
  const encodePassword = (p: string) =>
    p === PROXY_PASSWORD_PLACEHOLDER ? p : encodeURIComponent(p);
  const userInfo = creds
    ? `${encodeURIComponent(creds.username)}:${encodePassword(creds.password)}@`
    : '';
  return `${proxy.type}://${userInfo}${proxy.host}:${proxy.port}`;
}

export const escapeShell = (str: string): string => `'${str.replace(/'/g, "'\\''")}'`;

/** curl expands `[1-3]` and `{a,b}` in a URL, so `?filter[name]=x` is an error without `--globoff`. */
export const needsGloboff = (url: string): boolean =>
  /[[\]{}]/.test(url.replace(/^\w+:\/\/\[[^\]]*\]/, ''));

/**
 * Shell word for an HTTP method. RFC 9110 tchar includes `` ` | & $ ' # `` — a
 * stored extension method must never reach a pasted shell command unquoted
 * (#857). Plain alphanumeric tokens stay bare so `curl -X GET` reads naturally.
 */
export const shellMethodWord = (method: string): string =>
  /^[A-Za-z0-9_-]+$/.test(method) ? method : escapeShell(method);

/**
 * Single-quoted PHP / Ruby string literal. Those languages interpolate `$var`,
 * `{$x}`, `#{x}`, `#$x`, `#@x` inside double quotes, and tchar allows `$ # '`,
 * so a method token is only inert inside single quotes (which interpret just
 * `\\` and `\'`).
 */
export const singleQuotedLiteral = (str: string): string =>
  `'${str.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * Contents of a double-quoted string literal: JSON's escapes (`\\` `\"` `\n`
 * `\r` `\t` `\b` `\f` `\uXXXX` for every other control character), which are
 * valid in JavaScript, Python and Go alike, plus U+2028/U+2029 (line
 * terminators in pre-ES2019 JavaScript). Not for Ruby (`#{}`) or PHP (`$`)
 * double quotes — see {@link rubyString} and {@link singleQuotedLiteral}.
 */
export const escapeJson = (str: string): string =>
  JSON.stringify(str)
    .slice(1, -1)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/**
 * Ruby double-quoted literal: JSON escapes (backslashes included), then every
 * `#` escaped so `#{…}` never interpolates. `\#` in the input becomes `\\\#`:
 * an escaped backslash followed by an escaped `#`.
 */
export const rubyString = (str: string): string =>
  `"${Array.from(escapeJson(str), (char) => (char === '#' ? '\\#' : char)).join('')}"`;

/**
 * A JSON body as a JavaScript expression. Strict JSON is also a JavaScript
 * literal, so it is emitted as written (`object: true`); anything else — an
 * unresolved `{{var}}`, a lenient body, a `__proto__` key (which a JS object
 * literal treats as the prototype), a number JavaScript rounds or respells, a
 * repeated key — is a string literal of the exact bytes (`object: false`).
 */
export const jsonBodyExpression = (raw: string): { code: string; object: boolean } => {
  try {
    const survives =
      JSON.stringify(JSON.parse(raw), null, 2) === prettyPrintJsonLossless(raw) &&
      !raw.includes('__proto__');
    if (survives)
      return {
        code: raw
          .trim()
          .replace(/\u2028/g, '\\u2028')
          .replace(/\u2029/g, '\\u2029'),
        object: true,
      };
  } catch {
    // not strict JSON: fall through to a string literal
  }
  return { code: `"${escapeJson(raw)}"`, object: false };
};

/**
 * URL string with `{{var}}` references left readable: masked secrets stay as
 * references, and URL serialization would otherwise percent-encode the braces.
 */
export const urlWithVariables = (url: URL): string =>
  url
    .toString()
    .replace(/%7B%7B(.*?)%7D%7D/gi, (_m, name: string) => `{{${decodeURIComponent(name)}}}`);

/**
 * `url` with `params` appended to its query. The query already on the URL is
 * kept byte-for-byte: `url.searchParams.append` would re-serialise all of it
 * (`%20` -> `+`, normalising escapes).
 */
export const urlWithParams = (url: URL, params: Record<string, string>): string => {
  const entries = Object.entries(params);
  if (entries.length === 0) return urlWithVariables(url);
  const href = url.toString();
  const hashAt = href.indexOf('#');
  const base = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : href.slice(hashAt);
  const extra = new URLSearchParams(entries).toString();
  const joiner = !base.includes('?') ? '?' : base.endsWith('?') || base.endsWith('&') ? '' : '&';
  return urlWithVariables(new URL(`${base}${joiner}${extra}${hash}`));
};
