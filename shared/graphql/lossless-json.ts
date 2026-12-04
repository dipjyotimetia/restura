/**
 * Lossless JSON parsing for GraphQL variables.
 *
 * `JSON.parse` + `JSON.stringify` rounds integers past 2^53 and rewrites `1.0`
 * as `1`. When the runtime supports it (`JSON.rawJSON` + the reviver `source`
 * context, Node 22+ / modern Chromium), every number whose canonical form
 * differs from its source token is wrapped in a raw-JSON value so a later
 * `JSON.stringify` emits the original token. Elsewhere this is plain
 * `JSON.parse` (graceful degradation).
 */

type RawJsonApi = {
  rawJSON?: (text: string) => unknown;
  isRawJSON?: (value: unknown) => boolean;
};

const rawApi = JSON as unknown as RawJsonApi;

/** True for a value produced by `JSON.rawJSON` (must be passed through untouched). */
export function isRawJson(value: unknown): boolean {
  return typeof rawApi.isRawJSON === 'function' && rawApi.isRawJSON(value);
}

export function parseJsonLossless(text: string): unknown {
  const rawJSON = rawApi.rawJSON;
  if (typeof rawJSON !== 'function') return JSON.parse(text);
  const reviver = (_key: string, value: unknown, context?: { source?: string }): unknown => {
    if (typeof value === 'number' && context?.source !== undefined) {
      if (JSON.stringify(value) !== context.source) return rawJSON.call(JSON, context.source);
    }
    return value;
  };
  return (JSON.parse as (t: string, r: typeof reviver) => unknown)(text, reviver);
}
