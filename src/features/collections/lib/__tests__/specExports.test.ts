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
    expect(openapi[0]).toBe('OpenAPI only describes HTTP requests: 1 other request was left out');
  });
});
