import { parseJsonLossless } from '@shared/graphql/lossless-json';
import { quoteBareTokens } from '@/lib/shared/jsonVariableTokens';
import type { HttpRequest } from '@/types';

/** `text` as a JSON value, with bare `{{tokens}}` read as strings; undefined when it isn't JSON. */
export function readVariablesText(text: string): unknown {
  if (!text.trim()) return {};
  try {
    return JSON.parse(quoteBareTokens(text));
  } catch {
    return undefined;
  }
}

export interface ParsedVariablesText {
  variables: Record<string, unknown>;
  /** Puts the bare `{{tokens}}` back into JSON serialised from `variables`. */
  restore: (json: string) => string;
}

/**
 * Parse the variables editor for Send. A bare `{{token}}` (`{"count": {{n}}}`)
 * only becomes JSON once the executor resolves it, so it travels as a marker
 * string and `restore` turns the marker back into the token in the wire text.
 * Throws the JSON error when the text is invalid for any other reason.
 */
export function parseVariablesText(text: string): ParsedVariablesText {
  const source = text.trim() ? text : '{}';
  const bare = new Map<string, string>();
  const prefix = `restura-variable-${crypto.randomUUID()}-`;
  const quoted = quoteBareTokens(source, (token) => {
    const marker = `${prefix}${bare.size}`;
    bare.set(JSON.stringify(marker), token);
    return marker;
  });
  let variables: Record<string, unknown>;
  try {
    variables = parseJsonLossless(quoted) as Record<string, unknown>;
  } catch (err) {
    // Report positions in the text the user typed.
    parseJsonLossless(source);
    throw err;
  }
  return {
    variables,
    restore: (json) => {
      let out = json;
      for (const [marker, token] of bare) out = out.replaceAll(marker, () => token);
      return out;
    },
  };
}

/** A saved body whose bare variables travel as markers. Invalid JSON is left for the shaper to report. */
export function markBareVariables(body: HttpRequest['body']): {
  body: HttpRequest['body'];
  restore: ParsedVariablesText['restore'];
} {
  if (body.graphqlVariables?.trim()) {
    try {
      const { variables, restore } = parseVariablesText(body.graphqlVariables);
      return { body: { ...body, graphqlVariables: JSON.stringify(variables) }, restore };
    } catch {
      // Not JSON.
    }
  }
  return { body, restore: (json) => json };
}

/** The wire request with its bare variables back in place (body, or GET params). */
export function restoreBareVariables(
  request: HttpRequest,
  restore: ParsedVariablesText['restore']
): HttpRequest {
  return {
    ...request,
    params: request.params.map((p) => (p.value ? { ...p, value: restore(p.value) } : p)),
    body:
      request.body.raw === undefined
        ? request.body
        : { ...request.body, raw: restore(request.body.raw) },
  };
}
