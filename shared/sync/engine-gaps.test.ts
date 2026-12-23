import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../types';
import { type SyncBase, type SyncResult, syncCollection } from './engine';
import { deriveSyncKeys, newKdfParams } from './engine-crypto';
import { SyncBlobExistsError } from './engine-types';
import { createS3Client, S3SyncProvider, type S3Transport } from './s3';
import {
  type CollectionSyncProvider,
  type RemoteRef,
  SyncConflictError,
  type SyncManifest,
} from './types';

class MemoryProvider implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  objects = new Map<string, Uint8Array>();
  manifest: RemoteRef | null = null;
  puts = 0;
  /** Throws instead of reading a blob (a dropped connection, a throttled bucket). */
  readError: Error | undefined;
  private n = 0;
  async getManifest() {
    return this.manifest ? structuredClone(this.manifest) : null;
  }
  async getObject(path: string) {
    if (this.readError) throw this.readError;
    const bytes = this.objects.get(path);
    if (!bytes) throw new Error(`missing ${path}`);
    return bytes.slice();
  }
  async putObject(path: string, bytes: Uint8Array) {
    this.puts++;
    if (this.objects.has(path)) throw new SyncBlobExistsError(path);
    this.objects.set(path, bytes.slice());
  }
  async deleteObject() {}
  async putManifest(value: SyncManifest, { ifMatch }: { ifMatch: string | null }) {
    const current = this.manifest?.etag ?? null;
    if (current !== ifMatch) throw new SyncConflictError(ifMatch, current);
    this.manifest = { value: structuredClone(value), etag: `"e${++this.n}"` };
    return this.manifest.etag;
  }
}

const req = (name: string, url = `https://api.test/${name}`): CollectionItem =>
  ({
    id: `id-${name}`,
    name,
    type: 'request',
    request: {
      id: `id-${name}`,
      name,
      type: 'http',
      method: 'GET',
      url,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
  }) as unknown as CollectionItem;

const folder = (name: string, items: CollectionItem[]): CollectionItem =>
  ({ id: `id-${name}`, name, type: 'folder', items }) as unknown as CollectionItem;

const coll = (items: CollectionItem[]): Collection =>
  ({ id: 'col-1', name: 'Shared', items }) as Collection;

const abc = () => [req('a'), req('b'), req('c')];

function push(
  provider: CollectionSyncProvider,
  items: CollectionItem[],
  base: SyncBase = {},
  extra: Partial<Parameters<typeof syncCollection>[0]> = {}
): Promise<SyncResult> {
  return syncCollection({
    provider,
    binding: { collectionId: 'col-1', channel: 's3', location: '', encrypt: false },
    collection: coll(items),
    base,
    ...extra,
  });
}

/** Both devices start from `start`; the peer syncs `remote` first, then this device `local`. */
async function diverge(start: CollectionItem[], remote: CollectionItem[], local: CollectionItem[]) {
  const provider = new MemoryProvider();
  const first = await push(provider, start);
  if (first.status !== 'synced') throw new Error('setup failed');
  const peer = await push(provider, remote, first.newBase);
  if (peer.status !== 'synced') throw new Error('peer sync failed');
  const mine = await push(provider, local, first.newBase);
  return { provider, mine, peerBase: peer.newBase };
}

function order(result: SyncResult, local: CollectionItem[]): string[] {
  if (result.status !== 'synced') {
    throw new Error(`conflicts: ${result.conflicts.map((c) => c.path).join(', ')}`);
  }
  return (result.pulledCollection?.items ?? local).map((i) => i.name);
}

describe('positions are not content', () => {
  it.each<[string, CollectionItem[], CollectionItem[], CollectionItem[], string[]]>([
    [
      'one deletes the first request, the other inserts at the top',
      abc(),
      [req('x'), ...abc()],
      [req('b'), req('c')],
      ['x', 'b', 'c'],
    ],
    [
      'one deletes the first request, the other the last (whose position shifted)',
      abc(),
      [req('a'), req('b')],
      [req('b'), req('c')],
      ['b'],
    ],
    [
      'one deletes two, the other inserts in the middle',
      [...abc(), req('d')],
      [req('a'), req('b'), req('x'), req('c'), req('d')],
      [req('c'), req('d')],
      ['x', 'c', 'd'],
    ],
    [
      'one reorders, the other inserts at the top',
      abc(),
      [req('x'), ...abc()],
      [req('c'), req('a'), req('b')],
      ['x', 'c', 'a', 'b'],
    ],
    [
      'folders count as siblings',
      [folder('f', [req('in')]), ...abc()],
      [req('x'), folder('f', [req('in')]), ...abc()],
      [folder('f', [req('in')]), req('b'), req('c')],
      ['x', 'f', 'b', 'c'],
    ],
  ])('%s', async (_name, start, remote, local, expected) => {
    const { provider, mine, peerBase } = await diverge(start, remote, local);
    expect(order(mine, local)).toEqual(expected);
    // The peer pulls the same order and neither side writes again.
    const peer = await push(provider, remote, peerBase);
    expect(order(peer, remote)).toEqual(expected);
    const revision = provider.manifest?.value.revision;
    if (peer.status !== 'synced') throw new Error('unreachable');
    const again = await push(provider, peer.pulledCollection?.items ?? remote, peer.newBase);
    expect(again).toMatchObject({ status: 'synced', revision, uploaded: 0 });
  });

  it('merges an edit into a request whose position shifted on both sides', async () => {
    const local = [req('b', 'https://api.test/edited'), req('c')];
    const { mine } = await diverge(abc(), [req('x'), ...abc()], local);
    expect(order(mine, local)).toEqual(['x', 'b', 'c']);
    expect(JSON.stringify(mine)).toContain('https://api.test/edited');
  });

  it('still asks when both sides reordered differently', async () => {
    const { mine } = await diverge(
      abc(),
      [req('c'), req('a'), req('b')],
      [req('b'), req('c'), req('a')]
    );
    expect(mine.status).toBe('conflicts');
  });

  it('still asks when an edited request was deleted by the other side', async () => {
    const { mine } = await diverge(
      abc(),
      [req('a'), req('b')],
      [req('b'), req('c', 'https://api.test/edited')]
    );
    expect(mine).toMatchObject({ status: 'conflicts', conflicts: [{ path: 'c.yaml' }] });
  });
});

describe('never writes a revision that no device could read back', () => {
  it('refuses a path longer than the reader accepts, before uploading anything', async () => {
    const provider = new MemoryProvider();
    let nested = [req('leaf')];
    for (let depth = 0; depth < 6; depth++) nested = [folder('n'.repeat(200) + depth, nested)];
    await expect(push(provider, nested)).rejects.toThrow(/name or folder path is too long/);
    expect(provider.puts).toBe(0);
    expect(provider.manifest).toBeNull();
  });

  it('refuses more files than the reader accepts, before uploading anything', async () => {
    const provider = new MemoryProvider();
    const many = Array.from({ length: 10_000 }, (_, i) => req(`r${i}`)); // plus the root file
    await expect(push(provider, many)).rejects.toThrow(/too many/i);
    expect(provider.puts).toBe(0);
  }, 60_000);

  it('refuses a manifest above the size the reader accepts', async () => {
    const sent: string[] = [];
    const transport: S3Transport = async (r) => {
      sent.push(`${r.method} ${r.key}`);
      return { status: r.method === 'GET' ? 404 : 200, etag: '"1"', body: new Uint8Array(0) };
    };
    const provider = new S3SyncProvider({
      client: createS3Client({ transport }),
      prefix: 'p',
      collectionId: 'col-1',
    });
    const objects = Array.from({ length: 9_000 }, (_, i) => ({
      path: `${'folder/'.repeat(30)}${i}.yaml`,
      sha256: 'a'.repeat(64),
      size: 1,
      encrypted: false,
    }));
    await expect(
      provider.putManifest(
        {
          format: 'restura-sync-manifest',
          version: 1,
          collectionId: 'col-1',
          revision: 1,
          updatedAt: '',
          objects,
        },
        { ifMatch: null }
      )
    ).rejects.toMatchObject({ code: 'too-large' });
    expect(sent).toEqual([]);
  });
});

describe('a failed request is not reported as tampering or a wrong passphrase', () => {
  const dropped = new Error('Could not reach the bucket endpoint.');

  it('while reading the encrypted index', async () => {
    const encryption = await deriveSyncKeys('correct horse', newKdfParams());
    const provider = new MemoryProvider();
    await push(provider, abc(), {}, { encryption });
    provider.readError = dropped;
    await expect(push(provider, abc(), {}, { encryption })).rejects.toBe(dropped);
  });

  it('while checking a blob that already exists', async () => {
    const provider = new MemoryProvider();
    await push(provider, abc());
    provider.manifest = null; // an earlier run uploaded blobs, then stopped
    provider.readError = dropped;
    await expect(push(provider, abc())).rejects.toBe(dropped);
  });
});
