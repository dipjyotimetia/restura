import { describe, expect, it } from 'vitest';
import type { Collection } from '../types';
import { type SyncSuccess, syncCollection } from './engine';
import { reconcilePulledCollection } from './engine-reconcile';
import {
  type CollectionSyncProvider,
  type RemoteRef,
  SyncConflictError,
  type SyncManifest,
} from './types';

class Mem implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  objects = new Map<string, Uint8Array>();
  manifest: RemoteRef | null = null;
  n = 0;
  async getManifest() {
    return this.manifest ? structuredClone(this.manifest) : null;
  }
  async getObject(path: string) {
    return this.objects.get(path) as Uint8Array;
  }
  async putObject(path: string, bytes: Uint8Array) {
    this.objects.set(path, bytes);
  }
  async deleteObject() {}
  async putManifest(m: SyncManifest, { ifMatch }: { ifMatch: string | null }) {
    if ((this.manifest?.etag ?? null) !== ifMatch) throw new SyncConflictError(ifMatch, null);
    this.manifest = { value: structuredClone(m), etag: `"${++this.n}"` };
    return this.manifest.etag;
  }
}

function local(url: string): Collection {
  return {
    id: 'col-1',
    name: 'Team',
    auth: { type: 'bearer', bearer: { token: 'COLLECTION-TOKEN' } },
    variables: [
      { id: 'v-host', key: 'host', value: 'api.test', enabled: true },
      { id: 'v-key', key: 'apiKey', value: 'SECRET-VAR', enabled: true, secret: true },
      { id: 'v-mine', key: 'mine', value: 'PRIVATE-VAL', enabled: true, private: true },
    ],
    items: [
      {
        id: 'folder-local-id',
        name: 'Users',
        type: 'folder',
        items: [
          {
            id: 'req-local-id',
            name: 'Get user',
            type: 'request',
            request: {
              id: 'req-local-id',
              name: 'Get user',
              type: 'http',
              method: 'GET',
              url,
              headers: [
                { id: 'h1', key: 'Authorization', value: 'Bearer HEADER-SECRET', enabled: true },
              ],
              params: [],
              body: { type: 'none' },
              auth: { type: 'basic', basic: { username: 'me', password: 'PASSWORD' } },
            },
          },
        ],
      },
    ],
  } as unknown as Collection;
}

describe('reconcilePulledCollection (I1)', () => {
  it('keeps local ids, inline secrets and private variables while taking the peer edit', async () => {
    const provider = new Mem();
    const binding = { collectionId: 'col-1', channel: 's3' as const, location: '', encrypt: false };
    const a = await syncCollection({
      provider,
      binding,
      collection: local('https://api.test/v1'),
      base: {},
    });
    if (a.status !== 'synced') throw new Error('a');
    const peer = await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a.etag },
      collection: local('https://api.test/v2-peer'),
      base: a.newBase,
    });
    if (peer.status !== 'synced') throw new Error('peer');
    const pulled = await syncCollection({
      provider,
      binding: { ...binding, lastSyncedEtag: a.etag },
      collection: local('https://api.test/v1'),
      base: a.newBase,
    });
    const pulledCollection = (pulled as SyncSuccess).pulledCollection as Collection;
    expect(pulledCollection).toBeDefined();

    const applied = reconcilePulledCollection(local('https://api.test/v1'), pulledCollection);
    const folder = applied.items[0] as unknown as {
      id: string;
      items: Array<{
        id: string;
        request: Record<string, unknown> & {
          auth: { basic: { password: string } };
          headers: Array<{ value: string }>;
          id: string;
          url: string;
        };
      }>;
    };
    const request = folder.items[0]?.request as Record<string, unknown> & {
      auth: { basic: { password: string } };
      headers: Array<{ value: string }>;
      id: string;
      url: string;
    };
    expect(folder.id).toBe('folder-local-id');
    expect(folder.items[0]?.id).toBe('req-local-id');
    expect(request.id).toBe('req-local-id');
    expect(request.url).toBe('https://api.test/v2-peer');
    expect(request.auth.basic.password).toBe('PASSWORD');
    expect(request.headers[0]?.value).toBe('Bearer HEADER-SECRET');
    expect((applied.auth as { bearer: { token: string } }).bearer.token).toBe('COLLECTION-TOKEN');
    expect(applied.variables?.map((v) => [v.id, v.key, v.value])).toEqual([
      ['v-host', 'host', 'api.test'],
      ['v-key', 'apiKey', 'SECRET-VAR'],
      ['v-mine', 'mine', 'PRIVATE-VAL'],
    ]);
  });
});
