import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '../types';
import { buildGraphQLWireRequest, graphqlEnvelopeFromBody, parseGraphQLVariables } from './wire';

describe('graphqlEnvelopeFromBody', () => {
  it('sends nothing but an empty query for an empty body', () => {
    expect(graphqlEnvelopeFromBody({ type: 'graphql' })).toMatchObject({ query: '' });
  });

  it('lets saved variables replace those of a stored envelope, and blank ones keep them', () => {
    const raw = '{"query":"query Q { a }","variables":{"a":1}}';
    const variables = (graphqlVariables: string) =>
      graphqlEnvelopeFromBody({ type: 'graphql', raw, graphqlVariables }).variables;
    expect(variables('{"a":2}')).toEqual({ a: 2 });
    expect(variables('null')).toEqual({ a: 1 });
    expect(variables('')).toEqual({ a: 1 });
  });

  it('refuses variables that are not an object', () => {
    expect(() => parseGraphQLVariables('[1]')).toThrow('must be a JSON object');
    expect(() => parseGraphQLVariables('{')).toThrow();
  });
});

describe('buildGraphQLWireRequest', () => {
  it('keeps a content type and accept the user set', () => {
    const rows = [
      ['accept', 'application/json'],
      ['content-type', 'application/graphql+json'],
    ].map(([key = '', value = '']) => ({ id: key, key, value, enabled: true }));
    const request = {
      id: 'r',
      name: 'Q',
      type: 'http',
      method: 'POST',
      url: 'https://a.test/graphql',
      headers: rows,
      params: [],
      body: { type: 'graphql', raw: '{ a }' },
      auth: { type: 'none' },
    } as HttpRequest;
    const wire = buildGraphQLWireRequest(request, { query: '{ a }' });
    expect(wire).toMatchObject({ ok: true, request: { headers: rows } });
  });
});

it('does not quote the text of invalid variables, which can hold a secret', () => {
  expect(() => parseGraphQLVariables('{"pin":PrivTokenValue}')).toThrow(/^((?!Priv).)*$/);
});
