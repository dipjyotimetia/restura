import { quoteBareTokens } from '@/lib/shared/jsonVariableTokens';

/**
 * `{{var}}` substitution into a gRPC JSON message (G-14).
 *
 * A plain-text replace lets a value containing `"`, `\` or a newline break the
 * surrounding string literal (or inject extra fields). When the message is
 * valid JSON apart from bare tokens, tokens that sit inside a string literal are replaced with the
 * JSON-escaped value; tokens outside a literal (e.g. a bare `{{count}}`) are
 * replaced verbatim. Messages that aren't valid JSON fall back to plain text
 * substitution, so the downstream "Invalid JSON message" error still names the
 * parse problem. The raw text is otherwise preserved (no re-serialisation), so
 * big-integer literals keep their digits.
 */
const STRING_LITERAL = /"(?:\\.|[^"\\])*"/g;
const TOKEN = /\{\{[^{}]+\}\}/g;

/** The JSON string-escaped form of `value`, without the surrounding quotes. */
function escapeForJsonString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param resolveText resolves a piece of text (a single `{{token}}` here) to
 *   its substituted value; unresolved tokens must come back unchanged.
 */
export function substituteJsonMessage(
  message: string,
  resolveText: (text: string) => string
): string {
  if (!message) return message;
  if (!isValidJson(quoteBareTokens(message))) return resolveText(message);

  let out = '';
  let last = 0;
  for (const m of message.matchAll(STRING_LITERAL)) {
    const start = m.index ?? 0;
    out += resolveText(message.slice(last, start));
    const literal = m[0];
    out += literal.replace(TOKEN, (token) => escapeForJsonString(resolveText(token)));
    last = start + literal.length;
  }
  return out + resolveText(message.slice(last));
}
