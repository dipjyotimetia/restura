import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import { exportCollectionAsHar, exportCollectionAsOpenApi } from '../specExports';

const http = (id: string, auth: object = { type: 'none' }) => ({
  id,
  name: id,
  type: 'request' as const,
  request: {
    id,
    name: id,
    type: 'http',
    method: 'GET',
    url: `https://api.test/${id}`,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth,
  },
});

function collection(items: unknown[]): Collection {
  return { id: 'c1', name: 'Col', items } as unknown as Collection;
}

describe('specExports', () => {
  it('exports HTTP requests with no warnings when nothing is left out', () => {
    const result = exportCollectionAsHar(collection([http('a')]));
    expect(result.warnings).toEqual([]);
    expect(JSON.stringify(result.data)).toContain('https://api.test/a');
  });

  it('names non-HTTP requests and auth that the format leaves out', () => {
    const items = [
      http('a', { type: 'bearer', bearer: { token: 't' } }),
      {
        id: 'f',
        name: 'f',
        type: 'folder',
        items: [
          {
            id: 'ws',
            name: 'ws',
            type: 'request',
            request: { id: 'ws', name: 'ws', type: 'websocket', url: 'wss://x' },
          },
        ],
      },
    ];
    const har = exportCollectionAsHar(collection(items)).warnings;
    expect(har).toContain('HAR only describes HTTP requests: 1 other request was left out');
    expect(har).toContain("HAR export doesn't include auth settings");

    const openapi = exportCollectionAsOpenApi(collection(items)).warnings;
    expect(openapi).toEqual(['OpenAPI only describes HTTP requests: 1 other request was left out']);
  });

  it('declares every security scheme an OpenAPI operation names, without credentials', () => {
    const { data } = exportCollectionAsOpenApi(
      collection([
        http('a', { type: 'bearer', bearer: { token: 'secret-token' } }),
        http('b', { type: 'api-key', apiKey: { key: 'X-Key', value: 'k-123', in: 'header' } }),
      ])
    );
    const doc = data as {
      paths: Record<string, Record<string, { security?: object[] }>>;
      components?: { securitySchemes?: Record<string, object> };
    };
    expect(doc.paths['/a']?.get?.security).toEqual([{ bearerAuth: [] }]);
    expect(doc.components?.securitySchemes).toEqual({
      bearerAuth: { type: 'http', scheme: 'bearer' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Key' },
    });
    const text = JSON.stringify(data);
    expect(text).not.toContain('secret-token');
    expect(text).not.toContain('k-123');
  });

  it('adds no components when no operation has auth', () => {
    expect(exportCollectionAsOpenApi(collection([http('a')])).data).not.toHaveProperty(
      'components'
    );
  });

  it('says when folder or collection auth is left out of OpenAPI', () => {
    const c = {
      ...collection([http('a')]),
      auth: { type: 'bearer', bearer: { token: 't' } },
    } as unknown as Collection;
    expect(exportCollectionAsOpenApi(c).warnings).toEqual([
      "OpenAPI export names only each request's own auth scheme: folder and collection auth are left out",
    ]);
  });

  it('says when API key requests use different key names', () => {
    const warnings = exportCollectionAsOpenApi(
      collection([
        http('a', { type: 'api-key', apiKey: { key: 'X-Key', value: '1', in: 'header' } }),
        http('b', { type: 'api-key', apiKey: { key: 'token', value: '2', in: 'query' } }),
      ])
    ).warnings;
    expect(warnings).toContain(
      'OpenAPI export describes one API key scheme (X-Key); requests that use another key name share it'
    );
  });
});
