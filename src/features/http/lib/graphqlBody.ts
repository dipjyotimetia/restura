import { injectGraphQLBody, injectJsonText } from '@shared/graphql/inject';
import { buildGraphQLWireRequest, graphqlEnvelopeFromBody } from '@shared/graphql/wire';
import type { ProxyBody } from '@shared/protocol/request-spec';
import type { HttpRequest } from '@/types';

/** The rows `buildGraphQLWireRequest` adds to a GET whose value is JSON. */
const JSON_PARAM_KEYS = new Set(['variables', 'extensions']);

export interface ShapedGraphQL {
  request: HttpRequest;
  /** The proxy body, built from already-resolved text (never resolved again). */
  body: ProxyBody;
  /** Query rows the wire builder added (GET), already resolved. */
  builtParams: ReadonlySet<HttpRequest['params'][number]>;
}

/**
 * Shape a `graphql` body for the wire with the shared builders, as the CLI
 * runner does (`cli/src/runner/executors/http.ts` `shapeGraphQL`): JSON-safe
 * `{{var}}` substitution in the document and variables, then the
 * `{query, variables, operationName}` envelope (POST) or URL params (GET), plus
 * the spec Accept / Content-Type. Throws for invalid variables JSON or a GET
 * that cannot carry the operation — nothing is sent. Undefined for any other body.
 *
 * With `shaped` the GraphQL module has built the envelope (its scripts read it)
 * and only the substitution is left, JSON-safe here too: a plain one would let a
 * value holding `"` break the variables JSON.
 */
export function shapeGraphQLBody(
  request: HttpRequest,
  resolve: (text: string) => string,
  shaped = false
): ShapedGraphQL | undefined {
  if (shaped) return resolveShaped(request, resolve);
  if (request.body.type !== 'graphql') return undefined;
  const envelope = graphqlEnvelopeFromBody(injectGraphQLBody(request.body, resolve));
  const wire = buildGraphQLWireRequest(request, envelope);
  if (!wire.ok) throw new Error(wire.error);
  const existing = new Set(request.params);
  const builtParams = new Set(wire.request.params.filter((p) => !existing.has(p)));
  const body: ProxyBody =
    wire.method === 'GET'
      ? { bodyType: 'none' }
      : {
          bodyType: 'json',
          ...(wire.request.body.raw !== undefined ? { data: wire.request.body.raw } : {}),
        };
  return { request: wire.request, body, builtParams };
}

function resolveShaped(request: HttpRequest, resolve: (text: string) => string): ShapedGraphQL {
  const { raw } = request.body;
  if (raw !== undefined) {
    const data = injectJsonText(raw, resolve);
    return { request, body: { bodyType: 'json', data }, builtParams: new Set() };
  }
  const builtParams = new Set<HttpRequest['params'][number]>();
  const params = request.params.map((row) => {
    if (!row.enabled || !JSON_PARAM_KEYS.has(row.key)) return row;
    const resolved = { ...row, value: injectJsonText(row.value, resolve) };
    builtParams.add(resolved);
    return resolved;
  });
  return { request: { ...request, params }, body: { bodyType: 'none' }, builtParams };
}
