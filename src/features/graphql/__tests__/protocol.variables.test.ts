// What a GraphQL run puts on the wire once `{{vars}}` are substituted, for a
// request shaped by the GraphQL tab's Send and for a saved one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@/types';

const executeProxiedRequestMock = vi.fn();
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedRequest: (...args: unknown[]) => executeProxiedRequestMock(...args),
  executeProxiedStreamingRequest: vi.fn(),
  ProxyTransportError: class ProxyTransportError extends Error {},
}));

import { buildGraphQLWireRequest } from '../lib/graphqlHttp';
import { parseVariablesText, restoreBareVariables } from '../lib/variablesText';
import { graphqlProtocol } from '../protocol';

const QUERY = 'query Q($name: String) { hi(name: $name) }';

function savedRequest(method: 'GET' | 'POST', graphqlVariables: string): HttpRequest {
  return {
    id: 'gql-1',
    name: 'Q',
    type: 'http',
    method,
    url: 'https://api.example.com/graphql',
    headers: [],
    params: [],
    body: { type: 'graphql', raw: QUERY, graphqlVariables },
    auth: { type: 'none' },
  };
}

/** The request as the GraphQL tab hands it to the runner. */
function sentFromTab(request: HttpRequest): HttpRequest {
  const { variables, restore } = parseVariablesText(request.body.graphqlVariables ?? '');
  const wire = buildGraphQLWireRequest(request, { query: QUERY, variables, operationName: 'Q' });
  if (!wire.ok) throw new Error(wire.error);
  return restoreBareVariables(wire.request, restore);
}

async function wireVariables(request: HttpRequest, variables: Record<string, string>) {
  await graphqlProtocol.runRequest(request, { signal: new AbortController().signal, variables });
  const spec = executeProxiedRequestMock.mock.calls.at(-1)?.[0] as { url: string; data?: string };
  return request.method === 'GET'
    ? JSON.parse(new URL(spec.url).searchParams.get('variables') ?? '')
    : JSON.parse(spec.data ?? '').variables;
}

beforeEach(() => {
  executeProxiedRequestMock.mockReset().mockResolvedValue({
    status: 200,
    statusText: 'OK',
    headers: {},
    data: '{"data":{}}',
    size: 11,
  });
});

describe.each(['POST', 'GET'] as const)('GraphQL variables over %s', (method) => {
  it.each([
    ['the GraphQL tab', sentFromTab],
    ['a saved request', (request: HttpRequest) => request],
  ])('keep a value holding quotes intact from %s', async (_from, shape) => {
    const name = 'O"Brien \\ {{x}}';
    const request = shape(savedRequest(method, '{"name":"{{name}}"}'));
    expect(await wireVariables(request, { name })).toEqual({ name });
  });

  it.each([
    ['the GraphQL tab', sentFromTab],
    ['a saved request', (request: HttpRequest) => request],
  ])('take a bare token as a JSON value from %s', async (_from, shape) => {
    const request = shape(savedRequest(method, '{"limit": {{limit}}}'));
    expect(await wireVariables(request, { limit: '5' })).toEqual({ limit: 5 });
  });
});
