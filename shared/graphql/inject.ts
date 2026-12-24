/**
 * JSON-safe `{{variable}}` substitution for saved GraphQL bodies — shared by the
 * renderer (collection runs / saved-request runs) and the CLI runner so both
 * resolve a saved request to the same envelope.
 *
 * Plain string replacement breaks JSON as soon as a value holds a `"`, `\` or
 * a newline (`{"name": "{{name}}"}` with `O"Brien` is no longer JSON). When the
 * text parses as JSON, substitution runs inside each string value instead, so
 * the value is re-escaped on serialisation. An unquoted placeholder
 * (`{"limit": {{limit}}}`) gets its value as it is. Text that is still not JSON
 * falls back to plain substitution; the envelope builder then reports it.
 */

import type { HttpRequest } from '../types';
import { isRawJson, parseJsonLossless } from './lossless-json';

export type InjectText = (text: string) => string;

/** Substitute inside every string (keys are left as written) of a JSON value. */
export function injectJsonStrings(value: unknown, inject: InjectText): unknown {
  if (typeof value === 'string') return inject(value);
  if (isRawJson(value)) return value;
  if (Array.isArray(value)) return value.map((v) => injectJsonStrings(v, inject));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = injectJsonStrings(v, inject);
    return out;
  }
  return value;
}

/** A string, or a placeholder outside one. */
const STRING_OR_TOKEN = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|\{\{[^{}]*\}\}/g;

/**
 * Parse a JSON document whose unquoted placeholders are not JSON yet. Each one
 * is held as a marker string; `stringify` writes its value in the marker's place.
 */
function parseWithTokens(
  text: string,
  inject: InjectText
): { value: unknown; stringify: (value: unknown) => string } {
  try {
    return { value: parseJsonLossless(text), stringify: (value) => JSON.stringify(value) };
  } catch {
    const tokens: string[] = [];
    const marked = text.replace(STRING_OR_TOKEN, (match) =>
      match.startsWith('"') ? match : `"\uE000${tokens.push(match) - 1}\uE000"`
    );
    return {
      value: parseJsonLossless(marked),
      stringify: (value) =>
        JSON.stringify(value).replace(/"\uE000(\d+)\uE000"/g, (marker, index) => {
          const token = tokens[Number(index)];
          return token === undefined ? marker : inject(token);
        }),
    };
  }
}

/** JSON-safe substitution for a JSON document; plain substitution when it isn't JSON. */
export function injectJsonText(text: string, inject: InjectText): string {
  let parsed: ReturnType<typeof parseWithTokens>;
  try {
    parsed = parseWithTokens(text, inject);
  } catch {
    return inject(text);
  }
  return parsed.stringify(injectJsonStrings(parsed.value, inject));
}

/**
 * `body.raw` as a stored `{ query, variables, operationName }` envelope: resolve
 * the query / operationName strings and every string inside `variables`, keeping
 * the envelope shape. Anything else (a plain query document, or JSON that is not
 * an envelope object) gets plain substitution.
 */
function injectRaw(raw: string, inject: InjectText): string {
  let parsed: ReturnType<typeof parseWithTokens>;
  try {
    parsed = parseWithTokens(raw, inject);
  } catch {
    return inject(raw);
  }
  const { value, stringify } = parsed;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return inject(raw);
  const envelope = value as { query?: unknown; variables?: unknown; operationName?: unknown };
  const out: Record<string, unknown> = { ...envelope };
  if (typeof envelope.query === 'string') out.query = inject(envelope.query);
  if (envelope.variables && typeof envelope.variables === 'object') {
    out.variables = injectJsonStrings(envelope.variables, inject);
  }
  if (typeof envelope.operationName === 'string') {
    out.operationName = inject(envelope.operationName);
  }
  return stringify(out);
}

/** Resolve `{{vars}}` in a GraphQL body's document/envelope and variables JSON. */
export function injectGraphQLBody(
  body: HttpRequest['body'],
  inject: InjectText
): HttpRequest['body'] {
  let next = body;
  if (next.raw !== undefined) next = { ...next, raw: injectRaw(next.raw, inject) };
  if (next.graphqlVariables !== undefined) {
    next = { ...next, graphqlVariables: injectJsonText(next.graphqlVariables, inject) };
  }
  return next;
}
