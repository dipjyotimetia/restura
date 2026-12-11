/**
 * The light half of the GraphQL protocol module: metadata, defaults and
 * variable injection. The registry entry (`registry/bootstrap`) pairs it with
 * a lazy load of `./protocol`, so the runner (wire shaping, incremental
 * delivery, response normalisation) loads on the first GraphQL run.
 */
import { injectGraphQLBody } from '@shared/graphql/inject';
import { v4 as uuidv4 } from 'uuid';
import type { ProtocolMeta } from '@/features/registry/lazyProtocol';
import { injectString } from '@/features/workflows/lib/variableHelpers';
import type { HttpRequest, Request } from '@/types';

export function createDefaultGraphQLRequest(): HttpRequest {
  return {
    id: uuidv4(),
    name: 'New GraphQL Request',
    type: 'http',
    method: 'POST',
    url: '',
    headers: [],
    params: [],
    // Persist the protocol marker so saved GraphQL requests can be safely
    // selected by workflows without guessing from arbitrary JSON HTTP bodies.
    body: { type: 'graphql', raw: '' },
    auth: { type: 'none' },
  };
}

/**
 * GraphQL requests ride on an HTTP envelope: `body.raw` is the JSON
 * `{query, variables, operationName}` payload (or a saved query document) and
 * `body.graphqlVariables` the saved variables JSON. Substitution is JSON-safe
 * (shared `injectGraphQLBody`, same as the CLI): `{{var}}` resolves inside
 * string values, so a value holding `"` or `\` can't break the JSON. Text that
 * isn't JSON yet (the user is still typing) gets plain string substitution.
 */
export function injectGraphQLVariables(
  request: Request,
  variables: Record<string, string>,
  secretNames?: readonly string[]
): Request {
  if (request.type !== 'http') return request;
  const http = request as HttpRequest;
  const inject = (text: string) => injectString(text, variables, secretNames);
  const body = injectGraphQLBody(http.body, inject);

  return {
    ...http,
    url: inject(http.url),
    headers: http.headers.map((h) => ({
      ...h,
      key: inject(h.key),
      value: inject(h.value),
    })),
    params: http.params.map((p) => ({
      ...p,
      key: inject(p.key),
      value: inject(p.value),
    })),
    body,
  };
}

export const graphqlProtocolMeta: ProtocolMeta = {
  id: 'graphql',
  label: 'GraphQL',
  tabType: 'graphql',
  defaultRequest: createDefaultGraphQLRequest,
  injectVariables: injectGraphQLVariables,
};
