import { bodyTokenPatterns } from '@shared/protocol/secret-patterns';

/**
 * Redaction applied to every record before it reaches the on-disk log
 * (electron-log hook, so it also covers `autoUpdater.logger` and any other
 * direct electron-log caller, not only `createLogger()`).
 *
 * Defence in depth: call sites are still expected to avoid logging
 * credentials, but a stray `err.message` containing a URL with `?token=…`, or a
 * whole request object passed as a field, must not land in plaintext.
 */

const REDACTED = '[REDACTED]';
const MAX_STRING = 2000;
const MAX_INPUT = 16_000;
const MAX_DEPTH = 5;
const MAX_KEYS = 50;

/** Field names whose values are never written, whatever they contain. */
const SENSITIVE_KEY =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|passphrase|secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|private[-_]?key|client[-_]?secret|credentials?|session|sessionid|jwt|bearer|auth|cookies|signature|body|requestbody|responsebody|payload|headers)$|(?:token|secret|password|api[-_]?key|authorization|credentials?|signature)$/i;

const URL_IN_TEXT = /\b(?:https?|wss?):\/\/[^\s"'<>]+/gi;

/** Drop userinfo, query and fragment from every URL embedded in free text. */
function stripUrlSecrets(text: string): string {
  return text.replace(URL_IN_TEXT, (match) => {
    try {
      const u = new URL(match);
      u.username = '';
      u.password = '';
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch {
      const cut = match.search(/[?#]/);
      return cut === -1 ? match : match.slice(0, cut);
    }
  });
}

export function redactLogString(input: string): string {
  // Bound the regex input first: renderer-controlled strings can be huge.
  const bounded = input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) : input;
  let out = stripUrlSecrets(bounded);
  for (const pattern of bodyTokenPatterns()) out = out.replace(pattern, REDACTED);
  // Control characters (CR/LF/ANSI) would let a value forge extra log lines.
  out = out.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…[truncated]` : out;
}

export function redactLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactLogString(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? String(value) : value;
  }
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  seen.add(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLogString(value.message),
      stack: value.stack ? redactLogString(value.stack) : undefined,
    };
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return `[binary ${value.byteLength}B]`;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_KEYS).map((v) => redactLogValue(v, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  const keys = Object.keys(value);
  for (const key of keys.slice(0, MAX_KEYS)) {
    out[key] = SENSITIVE_KEY.test(key)
      ? REDACTED
      : redactLogValue((value as Record<string, unknown>)[key], depth + 1, seen);
  }
  if (keys.length > MAX_KEYS) out['_truncatedKeys'] = keys.length - MAX_KEYS;
  return out;
}
