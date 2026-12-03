import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { persistRefreshedInheritedAuth } from '../persistInheritedAuth';

const bearer = (token: string): AuthConfig => ({ type: 'bearer', bearer: { token } });

const requestItem = (reqId: string): CollectionItem => ({
  id: `item-${reqId}`,
  name: 'R',
  type: 'request',
  request: {
    id: reqId,
    name: 'R',
    type: 'http',
    method: 'GET',
    url: 'https://example.com',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
});

const seed = (collections: Collection[]) => useCollectionStore.setState({ collections });

describe('persistRefreshedInheritedAuth', () => {
  beforeEach(() => seed([]));

  it('writes a refreshed token back to the owning collection', () => {
    seed([{ id: 'c1', name: 'C', auth: bearer('old'), items: [requestItem('r1')] }]);

    expect(persistRefreshedInheritedAuth('r1', bearer('fresh'))).toBe(true);

    expect(JSON.stringify(useCollectionStore.getState().collections[0]?.auth)).toContain('fresh');
  });

  it('writes to the nearest folder, leaving the collection auth alone', () => {
    seed([
      {
        id: 'c1',
        name: 'C',
        auth: bearer('col'),
        items: [
          {
            id: 'f1',
            name: 'F',
            type: 'folder',
            auth: bearer('old'),
            items: [requestItem('r1')],
          },
        ],
      },
    ]);

    expect(persistRefreshedInheritedAuth('r1', bearer('fresh'))).toBe(true);

    const collection = useCollectionStore.getState().collections[0];
    expect(JSON.stringify(collection?.auth)).toContain('col');
    expect(JSON.stringify(collection?.items[0]?.auth)).toContain('fresh');
  });

  it('does nothing when no ancestor owns an auth', () => {
    seed([{ id: 'c1', name: 'C', items: [requestItem('r1')] }]);

    expect(persistRefreshedInheritedAuth('r1', bearer('fresh'))).toBe(false);
  });
});
