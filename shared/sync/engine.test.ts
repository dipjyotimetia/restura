import { beforeAll, describe, expect, it } from 'vitest';
import { internalToOC } from '../opencollection/from-internal';
import { collectionToLayoutFiles } from '../opencollection/layout';
import type { Collection, CollectionItem, HttpRequest } from '../types';
import {
  pullRemoteFiles,
  type SyncBase,
  SyncEncryptionError,
  SyncIntegrityError,
  SyncRollbackError,
  type SyncSuccess,
  syncCollection,
} from './engine';
import { deriveSyncKeys, newKdfParams, sha256Hex } from './engine-crypto';
import { SyncBlobExistsError } from './engine-types';
import { prepareCollectionForSync } from './prepare-collection';
import {
  type CollectionSyncProvider,
  type RemoteRef,
  type SyncBinding,
  SyncConflictError,
  type SyncManifest,
} from './types';

/** In-memory provider with S3 semantics: immutable blobs, CAS manifest. */
class MemoryProvider implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  objects = new Map<string, Uint8Array>();
  manifest: RemoteRef | null = null;
  manifestWrites = 0;
  private n = 0;
  /** Runs once, right before the next putManifest's CAS check (a racing writer). */
  beforePut: (() => Promise<void>) | undefined;
  alwaysConflict = false;

  async getManifest() {
    return this.manifest
      ? { value: structuredClone(this.manifest.value), etag: this.manifest.etag }
      : null;
  }
  async getObject(path: string) {
    const bytes = this.objects.get(path);
    if (!bytes) throw new Error(`missing ${path}`);
    return bytes.slice();
  }
  puts: string[] = [];
  /** S3 semantics: an existing blob answers like If-None-Match: * does (412). */
  strictBlobs = false;
  async putObject(path: string, bytes: Uint8Array) {
    this.puts.push(path);
    if (this.objects.has(path)) {
      if (this.strictBlobs) throw new SyncBlobExistsError(path);
      return;
    }
    this.objects.set(path, bytes.slice());
  }
  async deleteObject(path: string) {
    this.objects.delete(path);
  }
  async putManifest(manifest: SyncManifest, { ifMatch }: { ifMatch: string | null }) {
    const hook = this.beforePut;
    this.beforePut = undefined;
    await hook?.();
    const current = this.manifest?.etag ?? null;
    if (this.alwaysConflict || current !== ifMatch) throw new SyncConflictError(ifMatch, current);
    const etag = `"e${++this.n}"`;
    this.manifest = { value: structuredClone(manifest), etag };
    this.manifestWrites++;
    return etag;
  }
  storedText(): string {
    return [...this.objects.values()].map((b) => new TextDecoder().decode(b)).join('\n');
  }
}

function req(id: string, name: string, url: string, token?: string): CollectionItem {
  const request: HttpRequest = {
    id,
    name,
    type: 'http',
    method: 'GET',
    url,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: token ? { type: 'bearer', bearer: { token } } : { type: 'none' },
  } as unknown as HttpRequest;
  return { id, name, type: 'request', request } as unknown as CollectionItem;
}

function coll(items: CollectionItem[]): Collection {
  return { id: 'col-1', name: 'Shared', items } as Collection;
}

const binding = (patch: Partial<SyncBinding> = {}): SyncBinding => ({
  collectionId: 'col-1',
  channel: 's3',
  location: 's3://bucket/prefix',
  encrypt: false,
  ...patch,
});

/** One client's persisted state between syncs. */
interface Client {
  binding: SyncBinding;
  base: SyncBase;
  lastRevision?: number;
}

function fresh(): Client {
  return { binding: binding(), base: {} };
}

function remember(client: Client, result: SyncSuccess) {
  client.base = result.newBase;
  client.lastRevision = result.revision;
  client.binding = { ...client.binding, lastSyncedEtag: result.etag };
}

async function run(
  provider: MemoryProvider,
  client: Client,
  collection: Collection,
  extra: Partial<Parameters<typeof syncCollection>[0]> = {}
) {
  const result = await syncCollection({
    provider,
    binding: client.binding,
    collection,
    base: client.base,
    ...(client.lastRevision !== undefined ? { lastRevision: client.lastRevision } : {}),
    ...extra,
  });
  if (result.status === 'synced') remember(client, result);
  return result;
}

function names(collection: Collection | undefined): string[] {
  return (collection?.items ?? []).map((i) => i.name).sort();
}

describe('syncCollection', () => {
  it('uploads a first revision and is a no-op when nothing changed', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    const first = await run(provider, a, coll([req('r1', 'List users', 'https://api.test/users')]));
    expect(first.status).toBe('synced');
    expect((first as SyncSuccess).revision).toBe(1);
    expect(provider.manifest?.value.objects.map((o) => o.path).sort()).toEqual([
      'list-users.yaml',
      'opencollection.yml',
    ]);
    const again = await run(provider, a, coll([req('r1', 'List users', 'https://api.test/users')]));
    expect(again.status).toBe('synced');
    expect(provider.manifestWrites).toBe(1);
    expect((again as SyncSuccess).pulledCollection).toBeUndefined();
  });

  it('merges two writers that touched different requests', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    const r1 = req('r1', 'List users', 'https://api.test/users');
    await run(provider, a, coll([r1]));
    const b: Client = { ...structuredClone(a) };

    await run(provider, a, coll([r1, req('r2', 'From A', 'https://api.test/a')]));
    const merged = await run(provider, b, coll([r1, req('r3', 'From B', 'https://api.test/b')]));

    expect(merged.status).toBe('synced');
    expect(names((merged as SyncSuccess).pulledCollection)).toEqual([
      'From A',
      'From B',
      'List users',
    ]);
    expect(provider.manifest?.value.revision).toBe(3);

    // A pulls B's addition without writing.
    const pulled = await run(provider, a, coll([r1, req('r2', 'From A', 'https://api.test/a')]));
    expect(names((pulled as SyncSuccess).pulledCollection)).toEqual([
      'From A',
      'From B',
      'List users',
    ]);
    expect(provider.manifest?.value.revision).toBe(3);
  });

  it('reports a per-file conflict and applies a decided resolution', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v1')]));
    const b: Client = structuredClone(a);
    await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v2-from-a')]));

    const conflicted = await run(
      provider,
      b,
      coll([req('r1', 'Users', 'https://api.test/v2-from-b')])
    );
    expect(conflicted.status).toBe('conflicts');
    if (conflicted.status !== 'conflicts') return;
    expect(conflicted.conflicts.map((c) => c.path)).toEqual(['users.yaml']);
    const conflict = conflicted.conflicts[0];
    expect(conflict?.structured?.conflicts.map((c) => c.path)).toEqual(['/http/url']);
    expect(provider.manifest?.value.revision).toBe(2);

    const resolved = await run(
      provider,
      b,
      coll([req('r1', 'Users', 'https://api.test/v2-from-b')]),
      {
        resolutions: Object.fromEntries(
          conflicted.conflicts.map((c) => [
            c.path,
            { content: c.local ?? null, remoteSha256: c.remoteSha256, localSha256: c.localSha256 },
          ])
        ),
      }
    );
    expect(resolved.status).toBe('synced');
    expect(provider.storedText()).toContain('v2-from-b');
    expect(provider.manifest?.value.revision).toBe(3);
  });

  it('treats edit-vs-delete as a whole-file conflict', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    const keep = req('k', 'Keep', 'https://api.test/k');
    await run(provider, a, coll([keep, req('r1', 'Gone', 'https://api.test/1')]));
    const b: Client = structuredClone(a);
    await run(provider, a, coll([keep]));
    const result = await run(
      provider,
      b,
      coll([keep, req('r1', 'Gone', 'https://api.test/edited')])
    );
    expect(result.status).toBe('conflicts');
    if (result.status !== 'conflicts') return;
    expect(result.conflicts[0]?.path).toBe('gone.yaml');
    expect(result.conflicts[0]?.remote).toBeUndefined();
    expect(result.conflicts[0]?.local).toContain('edited');
    expect(result.conflicts[0]?.structured).toBeUndefined();
  });

  it('retries the compare-and-swap after a racing writer, merging their change', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    const r1 = req('r1', 'Base', 'https://api.test/base');
    await run(provider, a, coll([r1]));
    const b: Client = structuredClone(a);
    provider.beforePut = async () => {
      await run(provider, b, coll([r1, req('rb', 'Racer', 'https://api.test/racer')]));
    };
    const result = await run(provider, a, coll([r1, req('ra', 'Mine', 'https://api.test/mine')]));
    expect(result.status).toBe('synced');
    expect(names((result as SyncSuccess).pulledCollection)).toEqual(['Base', 'Mine', 'Racer']);
    expect(provider.manifest?.value.revision).toBe(3);
  });

  it('gives up with SyncConflictError after the retry budget', async () => {
    const provider = new MemoryProvider();
    provider.alwaysConflict = true;
    await expect(run(provider, fresh(), coll([]), { maxAttempts: 3 })).rejects.toBeInstanceOf(
      SyncConflictError
    );
  });

  it('rejects a remote manifest older than the last seen revision (rollback)', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    await run(provider, a, coll([]));
    a.lastRevision = 7;
    await expect(run(provider, a, coll([]))).rejects.toBeInstanceOf(SyncRollbackError);
    // A vanished manifest after a successful sync is treated the same way.
    provider.manifest = null;
    a.lastRevision = 1;
    await expect(run(provider, a, coll([]))).rejects.toBeInstanceOf(SyncRollbackError);
  });

  it('refuses a blob whose bytes do not match the manifest hash', async () => {
    const provider = new MemoryProvider();
    const a = fresh();
    await run(provider, a, coll([req('r1', 'One', 'https://api.test/1')]));
    for (const key of provider.objects.keys()) {
      provider.objects.set(key, new TextEncoder().encode('tampered: true\n'));
    }
    await expect(run(provider, fresh(), coll([]))).rejects.toBeInstanceOf(SyncIntegrityError);
  });

  it('never uploads inline secrets', async () => {
    const provider = new MemoryProvider();
    await run(
      provider,
      fresh(),
      coll([req('r1', 'Auth', 'https://api.test/x', 'SUPERSECRETTOKEN')])
    );
    expect(provider.storedText()).not.toContain('SUPERSECRETTOKEN');
  });

  describe('with client-side encryption', () => {
    const kdf = newKdfParams();
    // PBKDF2 at the 600k floor is slow: derive each passphrase once per file.
    const derived: Record<string, Awaited<ReturnType<typeof deriveSyncKeys>>> = {};
    beforeAll(async () => {
      for (const phrase of ['correct horse battery staple', 'right', 'wrong']) {
        derived[phrase] = await deriveSyncKeys(phrase, kdf);
      }
    }, 30_000);
    const keysFor = (phrase: string) =>
      derived[phrase] as Awaited<ReturnType<typeof deriveSyncKeys>>;

    it('stores only ciphertext, hides the object list and round-trips to a second client', async () => {
      const provider = new MemoryProvider();
      const keys = keysFor('correct horse battery staple');
      const a: Client = { binding: binding({ encrypt: true }), base: {} };
      await run(provider, a, coll([req('r1', 'Hidden request', 'https://api.test/hidden')]), {
        encryption: keys,
      });
      expect(provider.storedText()).not.toMatch(/Hidden|api\.test|opencollection/);
      const manifest = provider.manifest?.value;
      expect(manifest?.encryption?.kdf).toEqual({ name: 'PBKDF2-SHA256', ...kdf });
      expect(manifest?.objects).toHaveLength(1);
      expect(manifest?.objects[0]).toMatchObject({ path: '.restura-index', encrypted: true });
      expect(JSON.stringify(manifest)).not.toContain('.yaml');
      for (const key of provider.objects.keys()) expect(key).toMatch(/^blobs\/[A-Za-z0-9_-]{43}$/);

      const b: Client = { binding: binding({ encrypt: true }), base: {} };
      const keysB = keysFor('correct horse battery staple');
      const pulled = await run(provider, b, coll([]), { encryption: keysB });
      expect(names((pulled as SyncSuccess).pulledCollection)).toEqual(['Hidden request']);
    });

    it('fails closed on a wrong passphrase and on a missing key', async () => {
      const provider = new MemoryProvider();
      const keys = keysFor('right');
      await run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
        encryption: keys,
      });
      const wrong = keysFor('wrong');
      await expect(
        run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
          encryption: wrong,
        })
      ).rejects.toThrow(/decrypt/i);
      await expect(run(provider, fresh(), coll([]))).rejects.toThrow(/encrypted/i);
    });
  });

  describe('review round 1', () => {
    it('re-raises a conflict when the remote changed after the user resolved it (I3)', async () => {
      const provider = new MemoryProvider();
      const a = fresh();
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v1')]));
      const b: Client = structuredClone(a);
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/a1')]));
      const first = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b1')]));
      if (first.status !== 'conflicts') throw new Error('expected conflicts');
      const stale = Object.fromEntries(
        first.conflicts.map((c) => [
          c.path,
          { content: c.local ?? null, remoteSha256: c.remoteSha256, localSha256: c.localSha256 },
        ])
      );
      expect(first.conflicts[0]?.remoteSha256).toMatch(/^[0-9a-f]{64}$/);
      // The peer edits again while the user is resolving.
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/a2')]));
      const again = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b1')]), {
        resolutions: stale,
      });
      expect(again.status).toBe('conflicts');
      expect(provider.storedText()).toContain('a2');
      expect(provider.manifest?.value.revision).toBe(3);
    });

    it('re-raises a conflict when the local file changed after the user resolved it', async () => {
      const provider = new MemoryProvider();
      const a = fresh();
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v1')]));
      const b: Client = structuredClone(a);
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/a1')]));
      const first = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b1')]));
      if (first.status !== 'conflicts') throw new Error('expected conflicts');
      expect(first.conflicts[0]?.localSha256).toMatch(/^[0-9a-f]{64}$/);
      const answers = Object.fromEntries(
        first.conflicts.map((c) => [
          c.path,
          { content: c.remote ?? null, remoteSha256: c.remoteSha256, localSha256: c.localSha256 },
        ])
      );
      // The user edits the same request again before the answer is applied.
      const again = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b2')]), {
        resolutions: answers,
      });
      expect(again.status).toBe('conflicts');
      expect(provider.manifest?.value.revision).toBe(2);
    });

    it('redacts hand-edited resolution content before it is pushed (M1)', async () => {
      const provider = new MemoryProvider();
      const a = fresh();
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v1')]));
      const b: Client = structuredClone(a);
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/a1')]));
      const first = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b1')]));
      if (first.status !== 'conflicts') throw new Error('expected conflicts');
      // The user types a token into the merge editor.
      const typed = collectionToLayoutFiles(
        internalToOC(coll([req('r1', 'Users', 'https://api.test/merged', 'HANDTYPEDSECRET')]))
      );
      const answers = Object.fromEntries(
        first.conflicts.map((c) => [
          c.path,
          {
            content: typed[c.path] ?? null,
            remoteSha256: c.remoteSha256,
            localSha256: c.localSha256,
          },
        ])
      );
      expect(Object.values(answers).some((x) => x.content?.includes('HANDTYPEDSECRET'))).toBe(true);
      const done = await run(provider, b, coll([req('r1', 'Users', 'https://api.test/b1')]), {
        resolutions: answers,
      });
      expect(done.status).toBe('synced');
      expect(provider.storedText()).toContain('api.test/merged');
      expect(provider.storedText()).not.toContain('HANDTYPEDSECRET');
      if (done.status === 'synced') {
        expect(JSON.stringify(done.newBase)).not.toContain('HANDTYPEDSECRET');
      }
    });

    it('does not re-upload blobs across CAS retries (I6)', async () => {
      const provider = new MemoryProvider();
      const a = fresh();
      const r1 = req('r1', 'Base', 'https://api.test/base');
      await run(provider, a, coll([r1]));
      const b: Client = structuredClone(a);
      provider.beforePut = async () => {
        await run(provider, b, coll([r1, req('rb', 'Racer', 'https://api.test/racer')]));
      };
      provider.puts = [];
      await run(provider, a, coll([r1, req('ra', 'Mine', 'https://api.test/mine')]));
      const dupes = provider.puts.filter((p, i) => provider.puts.indexOf(p) !== i);
      expect(dupes).toEqual([]);
    });

    it('verifies an existing blob on a 412 and refuses a mismatch', async () => {
      const provider = new MemoryProvider();
      provider.strictBlobs = true;
      const a = fresh();
      await run(provider, a, coll([req('r1', 'One', 'https://api.test/1')]));
      // Same content again from a fresh client: existing blobs verify fine.
      const again = await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      expect(again.status).toBe('synced');
      // A squatted blob under the address of new content is refused.
      const other = new MemoryProvider();
      other.strictBlobs = true;
      const c = fresh();
      await run(other, c, coll([]));
      const probe = fresh();
      const victim = coll([req('r9', 'Nine', 'https://api.test/9')]);
      const text = prepareCollectionForSync(victim).files['nine.yaml'] ?? '';
      const addr = await sha256Hex(new TextEncoder().encode(text));
      other.objects.set(`blobs/${addr}`, new TextEncoder().encode('squatted'));
      void probe;
      const err = await run(other, c, victim).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncIntegrityError);
      expect((err as SyncIntegrityError).code).toBe('blob-mismatch');
    });

    it('rejects a same-revision manifest with a different etag, and absurd revisions (I2)', async () => {
      const provider = new MemoryProvider();
      const a = fresh();
      await run(provider, a, coll([req('r1', 'One', 'https://api.test/1')]));
      const manifest = provider.manifest as RemoteRef;
      provider.manifest = { value: manifest.value, etag: '"forged"' };
      await expect(run(provider, a, coll([]))).rejects.toBeInstanceOf(SyncRollbackError);
      provider.manifest = { value: { ...manifest.value, revision: 2 ** 31 + 1 }, etag: '"x"' };
      await expect(run(provider, a, coll([]))).rejects.toBeInstanceOf(SyncIntegrityError);
    });

    it('adopts the remote wholesale for a joining device (pull flow)', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'Remote one', 'https://api.test/1')]));
      const writes = provider.manifestWrites;
      const joiner = fresh();
      const result = await run(
        provider,
        joiner,
        { id: 'col-1', name: 'Placeholder', items: [] } as Collection,
        {
          adoptRemote: true,
        }
      );
      expect(result.status).toBe('synced');
      expect(names((result as SyncSuccess).pulledCollection)).toEqual(['Remote one']);
      expect((result as SyncSuccess).pulledCollection?.name).toBe('Shared');
      expect(provider.manifestWrites).toBe(writes);
    });
  });

  describe('encrypted rollback (I2)', () => {
    const kdf = newKdfParams();
    let keys: Awaited<ReturnType<typeof deriveSyncKeys>>;
    beforeAll(async () => {
      keys = await deriveSyncKeys('rollback test passphrase', kdf);
    }, 30_000);

    it('refuses an old encrypted manifest relabelled with a newer revision', async () => {
      const provider = new MemoryProvider();
      const a: Client = { binding: binding({ encrypt: true }), base: {} };
      await run(provider, a, coll([req('r1', 'V1', 'https://api.test/1')]), { encryption: keys });
      const rev1 = provider.manifest as RemoteRef;
      await run(provider, a, coll([req('r1', 'V1', 'https://api.test/2')]), { encryption: keys });
      await run(provider, a, coll([req('r1', 'V1', 'https://api.test/3')]), { encryption: keys });
      expect(a.lastRevision).toBe(3);
      provider.manifest = { value: { ...rev1.value, revision: 4 }, etag: '"replayed"' };
      const err = await run(provider, a, coll([req('r1', 'V1', 'https://api.test/3')]), {
        encryption: keys,
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncIntegrityError);
    });
  });

  describe('integrity and resolution edge cases', () => {
    /** Two clients diverge on the same request, so the second sees one conflict. */
    async function conflicted() {
      const provider = new MemoryProvider();
      const a = fresh();
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/v1')]));
      const b: Client = structuredClone(a);
      await run(provider, a, coll([req('r1', 'Users', 'https://api.test/from-a')]));
      const local = coll([req('r1', 'Users', 'https://api.test/from-b')]);
      const first = await run(provider, b, local);
      if (first.status !== 'conflicts') throw new Error('expected conflicts');
      const answer = (content: string | null) =>
        Object.fromEntries(
          first.conflicts.map((c) => [
            c.path,
            { content, remoteSha256: c.remoteSha256, localSha256: c.localSha256 },
          ])
        );
      return { provider, b, local, first, answer };
    }

    it('refuses to adopt a remote that does not exist', async () => {
      await expect(
        run(new MemoryProvider(), fresh(), coll([]), { adoptRemote: true })
      ).rejects.toThrow('There is no collection at this bucket location.');
    });

    it('a delete resolution removes the file from the merged result', async () => {
      const { provider, b, local, answer } = await conflicted();
      const done = await run(provider, b, local, { resolutions: answer(null) });
      expect(done.status).toBe('synced');
      expect(Object.keys((done as SyncSuccess).newBase)).toEqual(['opencollection.yml']);
      expect(names((done as SyncSuccess).pulledCollection)).toEqual([]);
    });

    it('refuses resolved content that is not a collection file', async () => {
      const { provider, b, local, answer } = await conflicted();
      // A scalar document is skipped by the layout reader, so it never comes back redacted.
      const err = await run(provider, b, local, { resolutions: answer('42\n') }).catch(
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(SyncIntegrityError);
      expect((err as SyncIntegrityError).code).toBe('resolution');
    });

    it('refuses a resolved YAML object with no info section instead of crashing', async () => {
      const { provider, b, local, answer } = await conflicted();
      // A mapping the layout reader accepts but the collection parser cannot read.
      const err = await run(provider, b, local, { resolutions: answer('just: text\n') }).catch(
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(SyncIntegrityError);
      expect((err as SyncIntegrityError).code).toBe('resolution');
      expect((err as Error).message).toMatch(/is not a valid collection file/);
    });

    it('keeps asking when a resolution is missing for a conflicted path', async () => {
      const { provider, b, local } = await conflicted();
      const again = await run(provider, b, local, { resolutions: {} });
      expect(again.status).toBe('conflicts');
    });

    it('refuses a manifest written for another collection', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      provider.manifest = {
        value: { ...(provider.manifest as RemoteRef).value, collectionId: 'col-other' },
        etag: (provider.manifest as RemoteRef).etag,
      };
      await expect(run(provider, fresh(), coll([]))).rejects.toThrow(
        'belongs to a different collection'
      );
    });

    it.each([
      ['an unsafe path', { path: '../x.yml' }],
      ['a non-hex hash', { sha256: 'Z'.repeat(64) }],
    ])('refuses a manifest entry with %s', async (_label, patch) => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      const ref = provider.manifest as RemoteRef;
      provider.manifest = {
        value: { ...ref.value, objects: ref.value.objects.map((o) => ({ ...o, ...patch })) },
        etag: ref.etag,
      };
      await expect(run(provider, fresh(), coll([]))).rejects.toThrow('invalid entry');
    });

    it('refuses a manifest listing the same path twice', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      const ref = provider.manifest as RemoteRef;
      provider.manifest = {
        value: { ...ref.value, objects: [...ref.value.objects, ref.value.objects[0] as never] },
        etag: ref.etag,
      };
      await expect(run(provider, fresh(), coll([]))).rejects.toThrow('invalid entry');
    });

    it('rethrows blob write failures that are not "already exists"', async () => {
      const provider = new MemoryProvider();
      provider.putObject = async () => {
        throw new Error('access denied');
      };
      await expect(
        run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]))
      ).rejects.toThrow('access denied');
    });

    it('stops at the maximum revision', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      const ref = provider.manifest as RemoteRef;
      provider.manifest = { value: { ...ref.value, revision: 2 ** 31 }, etag: ref.etag };
      const err = await run(
        provider,
        fresh(),
        coll([req('r2', 'Two', 'https://api.test/2')])
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SyncIntegrityError);
    });

    it('stamps the writer and the injected clock on the manifest', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]), {
        writer: 'laptop',
        now: () => new Date('2026-05-05T00:00:00.000Z'),
      });
      expect(provider.manifest?.value).toMatchObject({
        writer: 'laptop',
        updatedAt: '2026-05-05T00:00:00.000Z',
      });
    });
  });

  describe('pullRemoteFiles', () => {
    it('returns null for an empty location and every file of the current revision', async () => {
      const provider = new MemoryProvider();
      expect(await pullRemoteFiles({ provider, collectionId: 'col-1' })).toBeNull();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      const pulled = await pullRemoteFiles({ provider, collectionId: 'col-1' });
      expect(pulled?.revision).toBe(1);
      expect(Object.keys(pulled?.files ?? {}).sort()).toEqual(['one.yaml', 'opencollection.yml']);
      expect(pulled?.files['one.yaml']).toContain('https://api.test/1');
      expect(provider.manifestWrites).toBe(1);
    });
  });

  describe('encryption mismatches', () => {
    const kdf = newKdfParams();
    let keys: Awaited<ReturnType<typeof deriveSyncKeys>>;
    beforeAll(async () => {
      keys = await deriveSyncKeys('mismatch passphrase', kdf);
    }, 30_000);

    it('refuses a plain bucket for an encrypted binding', async () => {
      const provider = new MemoryProvider();
      await run(provider, fresh(), coll([req('r1', 'One', 'https://api.test/1')]));
      await expect(
        run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
          encryption: keys,
        })
      ).rejects.toBeInstanceOf(SyncEncryptionError);
    });

    it('refuses keys derived for other KDF settings', async () => {
      const provider = new MemoryProvider();
      const enc: Client = { binding: binding({ encrypt: true }), base: {} };
      await run(provider, enc, coll([]), { encryption: keys });
      const other = { ...keys, kdf: { ...keys.kdf, iterations: keys.kdf.iterations + 1 } };
      await expect(
        run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
          encryption: other,
        })
      ).rejects.toThrow('different encryption settings');
    });

    it('refuses an encrypted manifest that lists more than its index', async () => {
      const provider = new MemoryProvider();
      await run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
        encryption: keys,
      });
      const ref = provider.manifest as RemoteRef;
      provider.manifest = {
        value: { ...ref.value, objects: [...ref.value.objects, ref.value.objects[0] as never] },
        etag: ref.etag,
      };
      await expect(
        run(provider, { binding: binding({ encrypt: true }), base: {} }, coll([]), {
          encryption: keys,
        })
      ).rejects.toThrow('Encrypted manifest has no object index.');
    });

    it('pulls and decrypts read-only', async () => {
      const provider = new MemoryProvider();
      await run(
        provider,
        { binding: binding({ encrypt: true }), base: {} },
        coll([req('r1', 'Secret name', 'https://api.test/s')]),
        { encryption: keys }
      );
      const pulled = await pullRemoteFiles({ provider, collectionId: 'col-1', encryption: keys });
      expect(Object.values(pulled?.files ?? {}).join('\n')).toContain('Secret name');
    });
  });
});
