/**
 * "Inside a JSON string literal?" tracking for `{{var}}` substitution into JSON
 * text (#927, #890). The renderer's streaming resolver and Electron main (which
 * substitutes SecretRef-backed variables into an outbound frame) read the same
 * scanner, so a value lands JSON-escaped inside a string literal and raw
 * outside one on both sides.
 */
import { scanVariableTokens } from './tokens';

export interface JsonStringState {
  inString: boolean;
  escaped: boolean;
}

export function newJsonStringState(): JsonStringState {
  return { inString: false, escaped: false };
}

/** Advance the "inside a JSON string literal" state across `segment`. */
export function scanJsonString(segment: string, state: JsonStringState): void {
  for (const ch of segment) {
    if (state.escaped) state.escaped = false;
    else if (ch === '\\' && state.inString) state.escaped = true;
    else if (ch === '"') state.inString = !state.inString;
  }
}

/** `value` encoded for its place: JSON-escaped inside a string literal, raw elsewhere. */
export function encodeForJsonContext(value: string, inString: boolean): string {
  return inString ? JSON.stringify(value).slice(1, -1) : value;
}

/**
 * Single-pass token replacement that tells `replacer` whether each token sits
 * inside a JSON string literal of `text`. A token the replacer keeps (returns
 * `raw`) is scanned like the text around it, since its own characters are on
 * the wire; a replaced token leaves the state alone (its value is encoded for
 * its context).
 */
export function replaceVariableTokensInJson(
  text: string,
  replacer: (name: string, raw: string, inString: boolean) => string
): string {
  const state = newJsonStringState();
  let out = '';
  let cursor = 0;
  for (const { start, end, name } of scanVariableTokens(text)) {
    const before = text.slice(cursor, start);
    scanJsonString(before, state);
    const raw = text.slice(start, end);
    const replaced = replacer(name, raw, state.inString);
    if (replaced === raw) scanJsonString(raw, state);
    out += before + replaced;
    cursor = end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}
