import { isUrlHeaderName, scanUrlCredentials } from '@shared/collections/postman/text-redaction';
import { CREDENTIAL_HEADER_NAMES } from '@shared/protocol/credential-header-names';
import { bodyTokenPatterns, headerDenylistRegex } from '@shared/protocol/secret-patterns';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import type { ConsoleEntry, ConsoleFrame, ConsoleNativeDraft } from '@/store/useConsoleStore';

export const CONSOLE_REDACTED = '[REDACTED]';
const ENCODED_REDACTED = encodeURIComponent(CONSOLE_REDACTED);

const credentialHeaders = new Set(CREDENTIAL_HEADER_NAMES);
const headerPatterns = headerDenylistRegex();

export function isConsoleCredentialHeader(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return (
    normalized === 'cookie' ||
    normalized === 'set-cookie' ||
    credentialHeaders.has(normalized) ||
    isSecretFieldName(name) ||
    headerPatterns.some((pattern) => pattern.test(name))
  );
}

export function isCredentialQueryParam(name: string): boolean {
  return (
    isSecretFieldName(name) ||
    /^(?:access|refresh|id)?[-_]?token$/i.test(name) ||
    /^(?:client[-_]?)?secret$/i.test(name) ||
    /^(?:password|passwd|pwd|sig|signature|code|auth|session|sessionid|sid)$/i.test(name) ||
    /^x-(?:amz-(?:signature|security-token|credential)|goog-signature)$/i.test(name)
  );
}

/** ES2025 JSON source access; TypeScript's lib does not type it yet. */
const nativeJson = JSON as typeof JSON & {
  rawJSON?: (text: string) => unknown;
  isRawJSON?: (value: unknown) => boolean;
};

/** `JSON.parse` whose numbers print again as they were written: `1.0`, 20 digits. */
function parseKeepingNumbers(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' && context?.source && nativeJson.rawJSON
      ? nativeJson.rawJSON(context.source)
      : value
  );
}

function redactJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJson);
  if (!value || typeof value !== 'object' || nativeJson.isRawJSON?.(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      isSecretFieldName(key) ? CONSOLE_REDACTED : redactJson(child),
    ])
  );
}

/** Index just past the JSON string that opens at `start`; `limit` when it does not close before. */
function stringEnd(text: string, start: number, limit = text.length): number {
  let i = start + 1;
  while (i < limit) {
    if (text[i] === '"') return i + 1;
    i += text[i] === '\\' ? 2 : 1;
  }
  return limit;
}

/** Whether only spaces lie between `start` and a separator, a line break or the text's end. */
function endsField(text: string, start: number): boolean {
  let i = start;
  while (text[i] === ' ' || text[i] === '\t') i++;
  return i >= text.length || /[\r\n,}\]]/.test(text[i] as string);
}

/** Index just past the value at `start`: a string, `{{token}}`, object, array or bare word. */
function valueEnd(text: string, start: number): number {
  if (text[start] === '"') {
    let end = stringEnd(text, start);
    // `"hun" ter2"`: a quote ends the value only where a line or the field can end.
    while (end < text.length && !endsField(text, end)) end = stringEnd(text, end);
    return end;
  }
  let depth = 0;
  let i = start;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === '"') {
      i = stringEnd(text, i);
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (depth === 0) return i;
      depth--;
      if (depth === 0) return i + 1;
    } else if (depth === 0 && (ch === ',' || /\s/.test(ch))) return i;
    i++;
  }
  return text.length;
}

const skipSpace = (text: string, start: number): number => {
  let i = start;
  while (i < text.length && /\s/.test(text[i] as string)) i++;
  return i;
};

/** Longer keys are not field names worth checking. */
const MAX_FIELD_NAME = 200;

/**
 * Mask what follows a secret-looking `"name":` in text that does not parse as
 * JSON, whole objects and arrays included, as `redactJson` does. A scanner, not
 * a pattern: a body can be tens of MB, which overflows the regex stack.
 * Every quote is tried as the start of a name, so a stray one can't put the scan
 * out of step with the names after it. A value `keep` accepts stays as it is; when
 * that is an object or array, everything in it is checked as a secret of its own.
 */
export function redactJsonLikeFields(
  text: string,
  keep: (value: string) => boolean = () => false
): string {
  let out = '';
  let copied = 0;
  let secretUntil = 0;
  let i = text.indexOf('"');
  while (i !== -1) {
    const nameEnd = stringEnd(text, i, Math.min(text.length, i + MAX_FIELD_NAME));
    const colon = skipSpace(text, nameEnd);
    const isName = text[colon] === ':';
    const inSecret = i < secretUntil;
    if (inSecret || (isName && isSecretFieldName(text.slice(i + 1, nameEnd - 1)))) {
      const start = isName ? skipSpace(text, colon + 1) : i;
      const end = valueEnd(text, start);
      const value = text.slice(start, end);
      const kept = end <= start || keep(value);
      if (!kept) {
        out += `${text.slice(copied, start)}"${CONSOLE_REDACTED}"`;
        copied = end;
      }
      const nested = kept && /^(?:\[|\{(?!\{))/.test(value);
      if (nested) secretUntil = Math.max(secretUntil, end);
      i = text.indexOf('"', nested ? start + 1 : end);
    } else {
      i = text.indexOf('"', i + 1);
    }
  }
  return out + text.slice(copied);
}

/** Whether a captured row holds the mask, in its name or its value: it must not be sent. */
export function isMaskedRow(key: string, value: string): boolean {
  return isConsoleMasked(key) || isConsoleMasked(value);
}

function isConsoleMasked(value: string): boolean {
  return value.includes(CONSOLE_REDACTED) || value.includes(ENCODED_REDACTED);
}

/** Redact recognisable credentials from diagnostic text without changing safe text. */
export function sanitizeConsoleText(value: string): string {
  let text = value;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      // Preserve pretty-printed protocol frames so redaction does not turn
      // readable structured evidence into a different representation.
      const indent = /\n([\t ]+)"/.exec(text)?.[1];
      text = JSON.stringify(redactJson(parseKeepingNumbers(text)), null, indent);
    } catch {
      // Not quite JSON (`{"limit": {{limit}}}`, a cut-off body): go by the field names.
      text = redactJsonLikeFields(text);
    }
  }
  for (const pattern of bodyTokenPatterns()) text = text.replace(pattern, CONSOLE_REDACTED);
  // Cookies frequently reach connection/frame diagnostics as plain key=value text.
  return text.replace(
    /\b(?:session(?:id)?|sid|csrf|xsrf|auth(?:entication)?|access_token|refresh_token)=[^\s;,&"']+/gi,
    (match) => `${match.split('=', 1)[0]}=${CONSOLE_REDACTED}`
  );
}

/** `a=1&password=x` → secret-looking fields masked, every other byte as captured. */
function sanitizeFormText(value: string): string {
  const masked = value
    .split('&')
    .map((pair) => {
      const eq = pair.indexOf('=');
      if (eq < 0) return pair;
      const [name = ''] = new URLSearchParams(pair).keys();
      return isCredentialQueryParam(name) ? `${pair.slice(0, eq)}=${ENCODED_REDACTED}` : pair;
    })
    .join('&');
  return sanitizeConsoleText(masked);
}

function sanitizeRequestBody(request: ConsoleEntry['request']): Partial<ConsoleEntry['request']> {
  const { body, bodyType, formData } = request;
  return {
    ...(body !== undefined && {
      body:
        bodyType === 'x-www-form-urlencoded' ? sanitizeFormText(body) : sanitizeConsoleText(body),
    }),
    ...(formData && {
      formData: formData.map((field) => ({
        ...field,
        value: isCredentialQueryParam(field.name)
          ? CONSOLE_REDACTED
          : sanitizeConsoleText(field.value),
      })),
    }),
  };
}

/** An absolute URL with a host. `user:pw@host` parses as scheme `user:` with neither. */
function isHostUrl(value: string): boolean {
  try {
    return new URL(value).host !== '';
  } catch {
    return false;
  }
}

export function sanitizeConsoleUrl(value: string): string {
  if (isHostUrl(value)) {
    return scanUrlCredentials(value, {
      mask: ENCODED_REDACTED,
      userinfoMask: `${ENCODED_REDACTED}:${ENCODED_REDACTED}`,
      isSecretParam: isCredentialQueryParam,
    }).redacted;
  }
  const { redacted } = scanUrlCredentials(value, {
    mask: CONSOLE_REDACTED,
    isSecretParam: isCredentialQueryParam,
  });
  return sanitizeConsoleText(redacted);
}

/** RFC 6265 attributes safe to keep visible; anything else is dropped. */
const SET_COOKIE_ATTRIBUTES = new Set([
  'domain',
  'path',
  'expires',
  'max-age',
  'httponly',
  'secure',
  'samesite',
  'partitioned',
  'priority',
]);

/**
 * `name=value; attrs` → `name=[REDACTED]; <known attrs>` so the console Cookies
 * view still lists each cookie. A field without a `name=` pair, and any
 * unknown attribute (could carry anything), is redacted / dropped wholesale.
 */
export function redactSetCookie(raw: string): string {
  const [pair = '', ...attrs] = raw.split(';').map((s) => s.trim());
  const eq = pair.indexOf('=');
  const name = eq < 0 ? '' : pair.slice(0, eq).trim();
  if (!name) return CONSOLE_REDACTED;
  const kept = attrs.filter((attr) => {
    const i = attr.indexOf('=');
    return SET_COOKIE_ATTRIBUTES.has((i < 0 ? attr : attr.slice(0, i)).trim().toLowerCase());
  });
  return [
    `${sanitizeConsoleText(name)}=${CONSOLE_REDACTED}`,
    ...kept.map(sanitizeConsoleText),
  ].join('; ');
}

function sanitizeHeaderValue(name: string, value: string | string[]): string | string[] {
  const sanitize = isUrlHeaderName(name) ? sanitizeConsoleUrl : sanitizeConsoleText;
  return Array.isArray(value) ? value.map(sanitize) : sanitize(value);
}

export function sanitizeConsoleHeaders<T extends Record<string, string | string[]>>(headers: T): T {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      isConsoleCredentialHeader(key)
        ? Array.isArray(value)
          ? value.map(() => CONSOLE_REDACTED)
          : CONSOLE_REDACTED
        : sanitizeHeaderValue(key, value),
    ])
  ) as T;
}

function sanitizeDraft(
  draft: ConsoleNativeDraft | undefined,
  request: ConsoleEntry['request']
): ConsoleNativeDraft | undefined {
  if (!draft) return undefined;
  const { formData: _fields, ...textRequest } = request;
  switch (draft.kind) {
    case 'http':
      return {
        ...draft,
        url: sanitizeConsoleUrl(draft.url),
        headers: sanitizeConsoleHeaders(draft.headers),
        ...(draft.body !== undefined && sanitizeRequestBody({ ...textRequest, body: draft.body })),
      };
    case 'graphql':
      return {
        ...draft,
        url: sanitizeConsoleUrl(draft.url),
        headers: sanitizeConsoleHeaders(draft.headers),
        query: sanitizeConsoleText(draft.query),
        variables: sanitizeConsoleText(draft.variables),
        ...(draft.operationName !== undefined && {
          operationName: sanitizeConsoleText(draft.operationName),
        }),
      };
    case 'grpc':
      return {
        ...draft,
        url: sanitizeConsoleUrl(draft.url),
        service: sanitizeConsoleText(draft.service),
        method: sanitizeConsoleText(draft.method),
        message: sanitizeConsoleText(draft.message),
        metadata: sanitizeConsoleHeaders(draft.metadata),
      };
    case 'mcp':
      return {
        ...draft,
        url: sanitizeConsoleUrl(draft.url),
        headers: sanitizeConsoleHeaders(draft.headers),
        ...(draft.method !== undefined && { method: sanitizeConsoleText(draft.method) }),
        ...(draft.params !== undefined && { params: sanitizeConsoleText(draft.params) }),
      };
  }
}

/** The one-way console trust boundary. Call before any entry reaches state or persistence. */
export function sanitizeConsoleEntry(entry: Omit<ConsoleEntry, 'id'>): Omit<ConsoleEntry, 'id'> {
  const nativeDraft = sanitizeDraft(entry.nativeDraft, entry.request);
  return {
    ...entry,
    request: {
      ...entry.request,
      url: sanitizeConsoleUrl(entry.request.url),
      headers: sanitizeConsoleHeaders(entry.request.headers),
      ...sanitizeRequestBody(entry.request),
    },
    ...(entry.resolvedUrl !== undefined && { resolvedUrl: sanitizeConsoleUrl(entry.resolvedUrl) }),
    response: {
      ...entry.response,
      statusText: sanitizeConsoleText(entry.response.statusText),
      headers: sanitizeConsoleHeaders(entry.response.headers),
      // Cookie values are credentials (the set-cookie header stays fully
      // redacted); names + known attributes survive so the Cookies view works.
      ...(entry.response.setCookies && {
        setCookies: entry.response.setCookies.map(redactSetCookie),
      }),
      body: sanitizeConsoleText(entry.response.body),
    },
    ...(entry.scriptLogs && {
      scriptLogs: entry.scriptLogs.map((log) => ({
        ...log,
        message: sanitizeConsoleText(log.message),
      })),
    }),
    ...(entry.tests && {
      tests: entry.tests.map((test) => ({
        ...test,
        name: sanitizeConsoleText(test.name),
        ...(test.error !== undefined && { error: sanitizeConsoleText(test.error) }),
      })),
    }),
    ...(nativeDraft !== undefined && { nativeDraft }),
  };
}

/** Frames never leave the console insertion boundary as raw payloads. */
export function sanitizeConsoleFrame(frame: Omit<ConsoleFrame, 'id'>): Omit<ConsoleFrame, 'id'> {
  return {
    ...frame,
    ...(frame.label !== undefined && { label: sanitizeConsoleText(frame.label) }),
    payload: sanitizeConsoleText(frame.payload),
  };
}
