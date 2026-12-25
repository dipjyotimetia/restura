import { describe, expect, it } from 'vitest';
import type { HttpRequest } from '../../types';
import { exportPostmanV21, importPostmanCollection } from './index';

const info = { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/' };
const item = (request: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  info,
  item: [{ name: 'R', request: { method: 'POST', url: 'http://h/', ...request }, ...extra }],
});
const load = (data: unknown) => {
  const { collection, report } = importPostmanCollection(data);
  return {
    collection,
    request: collection.items[0]?.request as HttpRequest,
    warnings: report.warnings,
  };
};

describe('what counts as a Postman collection', () => {
  it('reads the answer of the Postman API', () => {
    expect(load({ collection: item({}) }).collection).toMatchObject({
      name: 'Shop',
      items: [{ name: 'R' }],
    });
  });

  it.each([
    [
      { version: 1, collections: [{ name: 'A' }, {}], environments: [] },
      /data dump with 2 .*\(A\)/,
    ],
    [{ collections: 'abcdef'.split('').map((name) => ({ name })) }, /\(a, b, c, d, e, …\)/],
    [{ collections: [] }, /data dump with 0 collections\. /],
    [{ id: '1', name: 'Old', requests: [] }, /v1 collection.*Collection v2\.1/],
    [{ foo: 1 }, /not a Postman collection/],
    [{ openapi: '3.0.0', info: { title: 'T' } }, /not a Postman collection/],
  ])('refuses %j with the reason', (data, reason) => {
    expect(() => importPostmanCollection(data)).toThrow(reason);
  });

  it('still reads a collection with an incomplete info or no items', () => {
    expect(load({ item: [] }).collection.items).toEqual([]);
    expect(load({ info: { _postman_id: '1', name: 'Empty' } }).collection.name).toBe('Empty');
  });
});

describe('GraphQL operationName', () => {
  it('is imported and exported', () => {
    const graphql = { query: 'query A { a }\nquery B { b }', operationName: 'B' };
    const { collection, request } = load(item({ body: { mode: 'graphql', graphql } }));
    expect(request.body.graphqlOperationName).toBe('B');
    const out = exportPostmanV21(collection);
    expect(out.collection.item[0]).toMatchObject({ request: { body: { graphql } } });
    expect(out.report.entries).toEqual([]);
  });
});

describe('OAuth 2.0 placement', () => {
  const oauth = (extra: Record<string, string>) =>
    item({
      auth: {
        type: 'oauth2',
        oauth2: Object.entries({ accessToken: 't', ...extra }).map(([key, value]) => ({
          key,
          value,
        })),
      },
    });

  it('sends the header prefix, and exports it', () => {
    const { collection, request, warnings } = load(
      oauth({ headerPrefix: 'Token ', tokenType: 'Bearer', addTokenTo: 'header' })
    );
    expect(request.auth.oauth2?.tokenType).toBe('Token');
    expect(warnings).toEqual([]);
    expect(JSON.stringify(exportPostmanV21(collection).collection)).toContain(
      '{"key":"headerPrefix","value":"Token","type":"string"}'
    );
  });

  it('reports a token that Postman puts in the URL, next to other losses', () => {
    const { warnings } = load(oauth({ addTokenTo: 'queryParams', grant_type: 'implicit' }));
    expect(warnings).toMatchObject([
      { construct: 'oauth2-grant' },
      { construct: 'oauth2-token-placement' },
    ]);
  });
});

it('names only the settings that are not applied', () => {
  const protocolProfileBehavior = { followRedirects: false, disableBodyPruning: true };
  const { request, warnings } = load(item({}, { protocolProfileBehavior }));
  expect(request.settings).toEqual({ followRedirects: false });
  expect(warnings).toMatchObject([
    {
      construct: 'protocol-profile-behavior',
      detail: expect.stringMatching(/: disableBodyPruning$/),
    },
  ]);
});
