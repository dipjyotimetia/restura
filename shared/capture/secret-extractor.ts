/**
 * Secret-safe redaction for captured exchanges.
 *
 * Runs BEFORE anything is persisted, exported, or sent over the desktop bridge.
 * Two layers, and a value goes when either one matches:
 *
 *  1. By name: header, query, form, multipart and JSON fields whose name looks
 *     like a credential, whatever the value looks like (`"password": "p@ss!"`).
 *     The name rule is the app's own (`isSecretFieldName`) plus the capture
 *     extras below.
 *  2. By shape: JWT / Bearer / `key=val` / prefixed provider tokens anywhere in
 *     a body or header, from the `secret-patterns` module shared with the AI
 *     redactor.
 *
 * On the request side a named secret becomes a `{{name}}` reference and is
 * reported, so the exported request still works once the variable has a value.
 * Everything else is masked in place. Only values are replaced, so a JSON or
 * form body stays parseable.
 */
import { bodyTokenPatterns, headerDenylistRegex } from '../protocol/secret-patterns';
import { isSecretFieldName } from '../secrets/key-value-redaction';
import type { CapturedBody, CapturedExchange, CapturedHeader } from './types';

// Fresh instances (the body patterns are stateful /g — never share the array).
const HEADER_DENYLIST_REGEX = headerDenylistRegex();
const BODY_TOKEN_PATTERNS = bodyTokenPatterns();

const MASK = '«redacted»';
/** `MASK` as UTF-8 bytes, for text that was decoded byte by byte with `atob`. */
const MASK_BYTES = '\u00c2\u00abredacted\u00c2\u00bb';

/** The text that replaces the value of the field called `name`. */
type Replace = (name: string) => string;
const mask: Replace = () => MASK;

export interface RedactedSecret {
  /** Variable name a consumer should create (also used inside `{{…}}`). */
  name: string;
  placeholder: string;
}

export interface RedactionResult {
  exchange: CapturedExchange;
  secrets: RedactedSecret[];
}

/** Session identifiers are credentials in captured traffic, unlike in a saved request. */
const SESSION_NAME = /^(?:x-)?(?:php|j|asp\.?net_?)?(?:session(?:[-_]?(?:id|key))?|sess|sid)$/i;

function headerIsDenied(name: string): boolean {
  return (
    isSecretFieldName(name) ||
    SESSION_NAME.test(name) ||
    HEADER_DENYLIST_REGEX.some((re) => re.test(name))
  );
}

// Credential-bearing query-param names. Broader than the header denylist because
// secrets in URLs use different conventions (OAuth ?code=, presigned
// ?X-Amz-Credential=).
const QUERY_PARAM_DENYLIST: RegExp[] = [/^code$/i, /^code_verifier$/i, /^client_assertion$/i];

function queryParamIsDenied(name: string): boolean {
  return headerIsDenied(name) || QUERY_PARAM_DENYLIST.some((re) => re.test(name));
}

/** `…Key` names that do hold a credential; `key`, `sortKey` or `issueKey` in a body do not. */
const CREDENTIAL_KEY =
  /(?:api|access|secret|private|signing|encryption|auth|account|master)[-_]?key/i;

/** Body fields: the header rule, minus the bare `key` that ordinary JSON is full of. */
function bodyFieldIsDenied(name: string): boolean {
  if (!headerIsDenied(name)) return false;
  return (
    !/key/i.test(name) || CREDENTIAL_KEY.test(name) || headerIsDenied(name.replace(/key/gi, ''))
  );
}

/** `Authorization` → `authorization`, `X-Api-Key` → `xApiKey`, `accessToken` stays. */
function toVarName(fieldName: string): string {
  const parts = fieldName
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (parts.length === 0) return 'secret';
  return parts.map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('');
}

/** `password": "` — kept when a `key=value` pattern matches, so JSON stays JSON. */
const PATTERN_KEY = /^(?:api[_-]?key|secret|password|token)["']?\s*[:=]\s*["']?/i;
const URL_USERINFO = /(:\/\/)[^\s/?#"'@<>]{1,512}@/g;

function maskText(input: string): string {
  let text = input.replace(URL_USERINFO, (match, slashes: string) =>
    match.includes('{{') ? match : `${slashes}${MASK}@`
  );
  for (const re of BODY_TOKEN_PATTERNS) {
    text = text.replace(re, (match) => `${PATTERN_KEY.exec(match)?.[0] ?? ''}${MASK}`);
  }
  return text;
}

function decodeName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

/** URL-encode, except the `{{name}}` references, which are filled in as written. */
function encodeKeepingRefs(text: string): string {
  return encodeURIComponent(text).replace(/%7B%7B(\w+)%7D%7D/g, '{{$1}}');
}

/**
 * The end of the JSON value at `start`, when there is one there: closed, and
 * with a quote as written. A value that only looks like it (`q=[draft&…`) must
 * not swallow the pairs after it.
 */
function jsonEnd(text: string, start: number): number | undefined {
  if (!/[[{]/.test(text[start] ?? '')) return undefined;
  const tokens = new RegExp(JSON_TOKEN);
  tokens.lastIndex = start;
  let depth = 0;
  let isQuoted = false;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const [part] = token;
    if (part === '{' || part === '[') depth++;
    else if (part === '}' || part === ']') depth--;
    else if (part.startsWith('"')) isQuoted = true;
    if (depth === 0) return isQuoted ? tokens.lastIndex : undefined;
  }
  return undefined;
}

/** Split at each `&`, except inside a value that is JSON as written (not URL-encoded). */
function splitPairs(text: string): string[] {
  const pairs: string[] = [];
  let start = 0;
  let scans = 0;
  while (start <= text.length) {
    const lead = /[=&]/g;
    lead.lastIndex = start;
    const eq = lead.exec(text)?.index ?? text.length;
    // Each unclosed value is read to the end of the text, so only so many are tried.
    const jsonAt = text[eq] === '=' && scans < 20 ? jsonEnd(text, eq + 1) : undefined;
    if (jsonAt === undefined && /[[{]/.test(text[eq + 1] ?? '')) scans++;
    const amp = text.indexOf('&', jsonAt ?? start);
    const end = amp === -1 ? text.length : amp;
    pairs.push(text.slice(start, end));
    start = end + 1;
  }
  return pairs;
}

/**
 * Replace credential values in an `a=1&b=2` string. Every other byte is kept, so
 * repeated names and the original escaping survive.
 */
function redactPairs(text: string, isDenied: (name: string) => boolean, replace: Replace): string {
  return splitPairs(text)
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq === -1 || eq === pair.length - 1) return pair;
      const name = decodeName(pair.slice(0, eq));
      const value = pair.slice(eq + 1);
      if (isDenied(name)) return `${pair.slice(0, eq + 1)}${replace(name)}`;
      // JSON that was not URL-encoded is changed in place and stays that way.
      if (/^[[{]/.test(value) && value.includes('"')) {
        return `${pair.slice(0, eq + 1)}${maskText(redactJsonFields(value, replace))}`;
      }
      const decoded = decodeName(value);
      const byField = /^\s*[[{]/.test(decoded) ? redactJsonFields(decoded, replace) : decoded;
      if (maskText(byField) !== byField) return `${pair.slice(0, eq + 1)}${replace(name)}`;
      return byField === decoded ? pair : `${pair.slice(0, eq + 1)}${encodeKeepingRefs(byField)}`;
    })
    .join('&');
}

/**
 * Redact the query and the fragment (OAuth's implicit flow returns
 * `#access_token=…`) of a URL-shaped string, absolute or relative.
 */
function redactUrlPairs(url: string, replace: Replace): string {
  const hashAt = url.indexOf('#');
  const beforeHash = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  let out = beforeHash;
  if (queryAt !== -1) {
    const query = redactPairs(beforeHash.slice(queryAt + 1), queryParamIsDenied, replace);
    out = `${beforeHash.slice(0, queryAt + 1)}${query}`;
  }
  if (hashAt === -1) return out;
  // A router fragment carries its own query: `#/callback?token=…`.
  const [, lead = '', rest = ''] = /^(#[^?=&]*\?|#)([\s\S]*)$/.exec(url.slice(hashAt)) ?? [];
  return `${out}${lead}${redactPairs(rest, queryParamIsDenied, replace)}`;
}

/** The exchange's own URL: userinfo, token-shaped path segments, query and fragment. */
function redactUrl(url: string, replace: Replace): string {
  const [, origin = '', path = '', tail = ''] =
    /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)([\s\S]*)$/i.exec(url) ?? [];
  const at = origin.lastIndexOf('@');
  const start = origin.indexOf('://') + 3;
  const safeOrigin =
    at === -1
      ? origin
      : `${origin.slice(0, start)}${redactUserInfo(origin.slice(start, at), replace)}${origin.slice(at)}`;
  const safePath = path
    .split('/')
    .map((segment) => (maskText(segment) === segment ? segment : replace('pathToken')))
    .join('/');
  return `${safeOrigin}${safePath}${redactUrlPairs(tail, replace)}`;
}

function redactUserInfo(userInfo: string, replace: Replace): string {
  const colon = userInfo.indexOf(':');
  // `https://<token>@host` has no password; the name is the secret.
  if (colon === -1) return replace('urlToken');
  return `${userInfo.slice(0, colon)}:${replace('password')}`;
}

/**
 * `"name": "text"` or `"name": 123`; the value may hold escapes. Runs of plain
 * characters are one loop each: a loop over `(?:plain|escape)` overflows the
 * regex stack on a value of a few megabytes, such as an inline image.
 */
const JSON_FIELD =
  /"([^"\\]{1,128})"(\s{0,16}:\s{0,16})(?:"([^"\\]*(?:\\[\s\S][^"\\]*)*)"|(-?\d[\d.eE+-]*))/g;
/**
 * A string (with the colon that makes it a key), a bracket, or what is between
 * them. A string that never ends runs to the end of the text.
 */
const JSON_TOKEN = /"([^"\\]*(?:\\[\s\S][^"\\]*)*)(?:"(\s{0,16}:)?|\\?$)|[{}[\]]|[^"{}[\]]+/g;
/** The field of a credential object that holds the credential itself. */
const VALUE_KEY = /^(?:value|data|raw|text|plaintext)$/i;
/** Under a session or token object: `"tokens": {"access": …}`, `"session": {"id": …}`. */
const TOKEN_KEY = /^(?:access|refresh|id)$/i;
/** A map from a name to its secret: `"passwords": {"alice": …}`. */
const SECRET_MAP = /(?:passwords|secrets)$/i;
const NUMBER = /-?\d[\d.eE+-]*/g;
/** How deep JSON packed in a JSON string is followed. */
const MAX_PACKED = 3;
/** `tokenCount: 512` is a number; a numeric password or PIN is still a secret. */
const COUNTED_NAME = /token|key|session/i;

/**
 * The same inside a JSON string: a stringified payload (`\"password\":\"x\"`) or
 * a literal argument in a GraphQL document (`password: \"x\"`).
 */
const NESTED_FIELD =
  /(?<![\w-])([A-Za-z_][\w-]{0,127})((?:\\")?\s{0,16}:\s{0,16}\\")([^"\\]*(?:\\(?!")[\s\S][^"\\]*)*)\\"/g;

/** An open bracket, with the credential name its contents are under ('' for none). */
interface OpenBracket {
  isList: boolean;
  /** Opened by the credential's own key, not by a list inside it. */
  isDirect: boolean;
  name: string;
}

/** The credential name that a bracket opened under `key` passes on. */
function nameInside(key: string, named: string, parent: OpenBracket | undefined): string {
  if (named) return named;
  // `"session": {"tools": [ … ]}`: another field's contents are not the credential.
  return key === '' || VALUE_KEY.test(key) ? (parent?.name ?? '') : '';
}

/** Whether a plain value under `key` in `parent` is the credential itself. */
function isCredentialValue(key: string, parent: OpenBracket | undefined): boolean {
  if (!parent?.name) return false;
  if (parent.isList || VALUE_KEY.test(key)) return true;
  if (TOKEN_KEY.test(key)) return /session|token/i.test(parent.name);
  return parent.isDirect && SECRET_MAP.test(parent.name);
}

/**
 * Redact the values of credential-named JSON fields, and the credentials inside
 * a list or object with such a name: `"passwords": ["a"]`,
 * `"credentials": [{"type": "password", "value": "a"}]`. Goes token by token, so
 * brackets and colons inside a string are never read as structure, and every
 * byte that is not a credential stays as it was sent (parsing would round a
 * long number).
 */
function redactJsonTokens(
  text: string,
  isDenied: (name: string) => boolean,
  replace: Replace,
  packed = 0
): string {
  let out = '';
  let copied = 0;
  const put = (from: number, to: number, value: string): void => {
    out += text.slice(copied, from) + value;
    copied = to;
  };
  const open: OpenBracket[] = [];
  let key = '';
  for (const token of text.matchAll(JSON_TOKEN)) {
    const [part, content, colon] = token;
    const end = token.index + part.length;
    if (colon !== undefined) {
      key = content ?? '';
      continue;
    }
    if (content === undefined && part.trim() === '') continue;
    const parent = open.at(-1);
    // A plural names a list or a map of credentials; `"tokens": 12` is a count.
    const isPlural = (part === '{' || part === '[') && /[^s]s$/i.test(key);
    const isNamed =
      key !== '' &&
      key.length <= 128 &&
      (isDenied(key) || (isPlural && isDenied(key.slice(0, -1))));
    const named = isNamed ? key : '';
    const name = named || (isCredentialValue(key, parent) ? (parent?.name ?? '') : '');
    if (content !== undefined) {
      if (content !== '' && name) put(token.index, end, `"${replace(name)}"`);
      else if (packed < MAX_PACKED && /^\s*[[{]/.test(content) && content.includes('\\"')) {
        const inner = unpackJsonString(content);
        const safe = inner && redactJsonTokens(inner, isDenied, replace, packed + 1);
        if (safe !== inner) put(token.index, end, JSON.stringify(safe));
      }
    } else if (part === '{' || part === '[') {
      open.push({
        isList: part === '[',
        isDirect: named !== '',
        name: nameInside(key, named, parent),
      });
    } else if (part === '}' || part === ']') {
      open.pop();
    } else if (name && !COUNTED_NAME.test(name)) {
      for (const digits of part.matchAll(NUMBER)) {
        const from = token.index + digits.index;
        put(from, from + digits[0].length, `"${replace(name)}"`);
        // Past the first comma, only a list still holds this credential.
        if (!parent?.isList) break;
      }
    }
    key = '';
  }
  return out + text.slice(copied);
}

/** The text in the content of a JSON string, or undefined when it is not one. */
function unpackJsonString(content: string): string | undefined {
  try {
    return JSON.parse(`"${content}"`) as string;
  } catch {
    return undefined;
  }
}

/**
 * Matched as text, not parsed, so truncated, streamed and line-delimited JSON is
 * covered too. The patterns after the token pass catch JSON inside other text,
 * where a stray quote puts the tokens out of step.
 */
function redactJsonFields(text: string, replace: Replace): string {
  // OAuth's `code` is a credential only in a token request; elsewhere it is an error code.
  const isTokenRequest = text.includes('"grant_type"');
  const isDenied = (name: string): boolean =>
    bodyFieldIsDenied(name) || (isTokenRequest && QUERY_PARAM_DENYLIST.some((re) => re.test(name)));
  return redactJsonTokens(text, isDenied, replace)
    .replace(JSON_FIELD, (match, name: string, sep: string, value?: string, num?: string) => {
      if (value === '' || !isDenied(name)) return match;
      if (num !== undefined && COUNTED_NAME.test(name)) return match;
      return `"${name}"${sep}"${replace(name)}"`;
    })
    .replace(NESTED_FIELD, (match, name: string, sep: string, value: string) =>
      value !== '' && isDenied(name) ? `${name}${sep}${replace(name)}\\"` : match
    );
}

/** Replace the value of credential-named text parts of a multipart body. */
function redactMultipart(text: string, replace: Replace): string {
  const boundary = /^--[^\r\n]+/.exec(text)?.[0];
  if (!boundary) return text;
  return text
    .split(boundary)
    .map((part) => {
      const [, head = '', name = '', value = ''] =
        /^(\r?\nContent-Disposition:[^\r\n]*?[; ]name="([^"\r\n]*)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([\s\S]*)$/i.exec(
          part
        ) ?? [];
      if (value.trim() === '' || /;\s*filename=/i.test(head) || !bodyFieldIsDenied(name)) {
        return part;
      }
      return `${head}${replace(name)}${part.endsWith('\r\n') ? '\r\n' : '\n'}`;
    })
    .join(boundary);
}

function looksLikeForm(text: string, contentType: string): boolean {
  if (contentType.includes('x-www-form-urlencoded')) return true;
  // The browser labels a string body `text/plain`, whatever is in it.
  const isUnlabelled = contentType === '' || contentType.startsWith('text/plain');
  return isUnlabelled && /^[^\s=&{}<"]+=/.test(text) && !/[\s<]/.test(text);
}

function redactBodyText(text: string, contentType: string, replace: Replace): string {
  const byName =
    contentType.includes('multipart/') || text.startsWith('--')
      ? redactMultipart(text, replace)
      : looksLikeForm(text, contentType)
        ? redactPairs(text, queryParamIsDenied, replace)
        : text;
  return maskText(redactJsonFields(byName, replace));
}

function redactBody(body: CapturedBody | undefined, contentType: string, replace: Replace): void {
  if (!body) return;
  if (body.text) body.text = redactBodyText(body.text, contentType, replace);
  // Token-bearing payloads (e.g. a JWT in a WebSocket frame) are frequently
  // captured base64-encoded; decode/mask/re-encode so they don't leak.
  if (body.base64) {
    try {
      const decoded = atob(body.base64);
      // Masked, never `{{name}}`: a variable is not filled in inside a binary body.
      const masked = redactBodyText(decoded, contentType, mask);
      if (masked !== decoded) body.base64 = btoa(masked.replaceAll(MASK, MASK_BYTES));
    } catch {
      /* not base64 — leave as-is */
    }
  }
}

/** Whether a credential was masked in a binary body. */
export function isMaskedBase64(base64: string): boolean {
  try {
    return atob(base64).includes(MASK_BYTES);
  } catch {
    return false;
  }
}

function contentTypeOf(headers: readonly CapturedHeader[], body: CapturedBody | undefined): string {
  const header = headers.find((h) => h.name.toLowerCase() === 'content-type')?.value;
  return (header ?? body?.mimeType ?? '').toLowerCase();
}

export function redactExchange(input: CapturedExchange): RedactionResult {
  const exchange = structuredClone(input);
  const secrets: RedactedSecret[] = [];
  const seen = new Set<string>();

  const reference: Replace = (fieldName) => {
    const name = toVarName(fieldName);
    const placeholder = `{{${name}}}`;
    if (!seen.has(name)) {
      seen.add(name);
      secrets.push({ name, placeholder });
    }
    return placeholder;
  };

  const redactHeaders = (headers: CapturedHeader[]): void => {
    for (const header of headers) {
      if (headerIsDenied(header.name)) {
        // Denylisted header name → replace the whole value with a reference.
        header.value = reference(header.name);
      } else {
        // Non-denylisted name can still carry a token in its value (e.g. a
        // `Location`/`Referer` redirect URL with ?code=/access_token, or a bare
        // Bearer/JWT). Mask in place — these aren't worth parameterizing.
        header.value = maskText(redactUrlPairs(header.value, mask));
      }
    }
  };

  const { request, response } = exchange;
  const requestType = contentTypeOf(request.headers, request.body);
  const responseType = response ? contentTypeOf(response.headers, response.body) : '';
  redactHeaders(request.headers);
  if (response) redactHeaders(response.headers);

  exchange.url = redactUrl(exchange.url, reference);
  // An export redacts again: a reference left by an earlier pass is still a secret to declare.
  for (const [placeholder, name = ''] of exchange.url.matchAll(/\{\{(\w+)\}\}/g)) {
    if (seen.has(name)) continue;
    seen.add(name);
    secrets.push({ name, placeholder });
  }
  redactBody(request.body, requestType, reference);
  redactBody(response?.body, responseType, mask);
  for (const frame of exchange.frames ?? []) redactBody(frame.payload, '', mask);

  return { exchange, secrets };
}
