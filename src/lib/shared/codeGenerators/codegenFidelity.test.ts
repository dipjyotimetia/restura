import { describe, expect, it } from 'vitest';
import { shapeGraphQLBody } from '@/features/http/lib/graphqlBody';
import type { HttpRequest } from '@/types';
import { generateCurl } from './curl';
import { generateGo } from './go';
import { type CodegenInput, prepareCodegen } from './prepare';
import { generatePython } from './python';

const req = (over: Partial<HttpRequest>): HttpRequest => ({
  id: 'r',
  name: 'r',
  type: 'http',
  method: 'GET',
  url: 'https://api.dev/items',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...over,
});

const prep = (request: HttpRequest, over: Partial<CodegenInput> = {}) =>
  prepareCodegen({
    request,
    auth: { type: 'none' },
    values: {},
    secretNames: new Set(),
    maskSecrets: false,
    shapeGraphQL: shapeGraphQLBody,
    ...over,
  });

describe('H-3: GraphQL body is generated as the JSON envelope', () => {
  const gql = req({
    method: 'POST',
    url: 'https://api.dev/graphql',
    body: {
      type: 'graphql',
      raw: 'query Q($id: ID!) { user(id: $id) { name } }',
      graphqlVariables: '{"id":"{{uid}}"}',
    },
  });

  it('emits {query, variables} as JSON with the JSON Content-Type', () => {
    const out = prep(gql, { values: { uid: '7' } });
    expect(out.request.body.type).toBe('json');
    expect(JSON.parse(out.request.body.raw ?? '')).toEqual({
      query: 'query Q($id: ID!) { user(id: $id) { name } }',
      variables: { id: '7' },
      operationName: 'Q',
    });
    expect(out.resolvedHeaders['Content-Type']).toBe('application/json');
    const curl = generateCurl(out);
    expect(curl).toContain('"query"');
    expect(curl).toContain('application/json');
  });

  it('does not resolve variables twice inside the envelope', () => {
    const out = prep(gql, { values: { uid: '{{other}}', other: 'LEAK' } });
    expect(out.request.body.raw).not.toContain('LEAK');
  });

  it('puts a GET operation in the query string', () => {
    const out = prep({ ...gql, method: 'GET' });
    expect(out.resolvedUrl).toContain('?query=');
    expect(out.request.body.type).toBe('none');
  });

  it('notes (and keeps the raw body) when the operation cannot be shaped', () => {
    const out = prep({ ...gql, body: { ...gql.body, graphqlVariables: '{not json' } });
    expect(out.notes.join(' ')).toMatch(/could not be shaped/);
  });
});

describe('H-4: query parameters keep order, repeats and as-typed values', () => {
  const request = req({
    url: 'https://api.dev/items?base=1',
    params: [
      { id: '1', key: 'tag', value: 'a+b', enabled: true },
      { id: '2', key: 'tag', value: 'c:d,e', enabled: true },
      { id: '3', key: 'q', value: '{{term}}', enabled: true },
      { id: '4', key: 'off', value: 'x', enabled: false },
    ],
  });

  it('folds ordered pairs into the URL exactly like the send path', () => {
    const out = prep(request, { values: { term: 'shoes' } });
    expect(out.resolvedUrl).toBe('https://api.dev/items?base=1&tag=a+b&tag=c:d,e&q=shoes');
    expect(out.resolvedParams).toEqual({});
  });

  it('every generator carries the repeated keys (no dict collapse, no + -> %2B)', () => {
    const out = prep(request, { values: { term: 'shoes' } });
    for (const code of [generateCurl(out), generatePython(out), generateGo(out)]) {
      expect(code).toContain('tag=a+b&tag=c:d,e');
      expect(code).not.toContain('%2B');
    }
  });

  it('keeps an unresolved {{var}} readable', () => {
    const out = prep(request);
    expect(out.resolvedUrl).toContain('q={{term}}');
  });

  it('adds an api-key query credential as a pair', () => {
    const out = prep(request, {
      auth: { type: 'api-key', apiKey: { key: 'key', value: 'k', in: 'query' } },
    });
    expect(out.resolvedUrl.endsWith('&key=k')).toBe(true);
  });
});
