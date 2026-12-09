import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '../../types';
import { syncCollection } from '../engine';
import { deriveSyncKeys } from '../engine-crypto';
import { isSyncBlobExistsError, SyncBlobExistsError } from '../engine-types';
import { SyncConflictError } from '../types';
import { createS3Client, type S3Transport, type S3WireRequest } from './client';
import {
  collectionRootKey,
  ensureSyncKdf,
  normalizeSyncPrefix,
  probeConditionalWrites,
  readSyncKdf,
  S3SyncProvider,
  SYNC_CONFIG_FILE,
} from './provider';
import { createWorkerS3Transport, fromWireRequest, toWireResponse } from './wire';

/** In-memory bucket honouring If-Match / If-None-Match like S3. */
function memoryBucket() {
  const store = new Map<string, { body: Uint8Array; etag: string }>();
  const log: S3WireRequest[] = [];
  let n = 0;
  const transport: S3Transport = async (req) => {
    log.push(req);
    const current = store.get(req.key);
    const h = req.headers ?? {};
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!current) return { status: 404, body: new Uint8Array(0) };
      return {
        status: 200,
        etag: current.etag,
        body: req.method === 'GET' ? current.body : new Uint8Array(0),
      };
    }
    if (req.method === 'DELETE') {
      store.delete(req.key);
      return { status: 204, body: new Uint8Array(0) };
    }
    if (h['if-none-match'] === '*' && current) return { status: 412, body: new Uint8Array(0) };
    if (h['if-match'] && h['if-match'] !== current?.etag)
      return { status: 412, body: new Uint8Array(0) };
    const etag = `"${++n}"`;
    store.set(req.key, { body: req.body ?? new Uint8Array(0), etag });
    return { status: 200, etag, body: new Uint8Array(0) };
  };
  return { store, log, transport };
}

const item = (name: string): CollectionItem =>
  ({
    id: name,
    name,
    type: 'request',
    request: {
      id: name,
      name,
      type: 'http',
      method: 'GET',
      url: `https://api.test/${name}`,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
  }) as unknown as CollectionItem;

describe('S3SyncProvider', () => {
  it('keeps every key under <prefix>/collections/<id>/', () => {
    expect(collectionRootKey('/team//api/', 'col-1')).toBe('team/api/collections/col-1/');
    expect(normalizeSyncPrefix('')).toBe('');
    expect(() => normalizeSyncPrefix('a/../b')).toThrow();
    expect(() => collectionRootKey('p', '../x')).toThrow();
    const provider = new S3SyncProvider({
      client: createS3Client({ transport: memoryBucket().transport }),
      prefix: 'p',
      collectionId: 'c',
    });
    return expect(provider.getObject('../manifest.json')).rejects.toThrow(/outside/);
  });

  it('creates the manifest with If-None-Match: * and updates it with If-Match', async () => {
    const bucket = memoryBucket();
    const provider = new S3SyncProvider({
      client: createS3Client({ transport: bucket.transport }),
      prefix: 'team',
      collectionId: 'col-1',
    });
    const binding = {
      collectionId: 'col-1',
      channel: 's3' as const,
      location: 's3://b/team',
      encrypt: false,
    };
    const first = await syncCollection({
      provider,
      binding,
      collection: { id: 'col-1', name: 'C', items: [item('a')] } as Collection,
      base: {},
    });
    expect(first.status).toBe('synced');
    const manifestPut = bucket.log.find(
      (r) => r.method === 'PUT' && r.key.endsWith('manifest.json')
    );
    expect(manifestPut?.headers?.['if-none-match']).toBe('*');
    expect([...bucket.store.keys()].every((k) => k.startsWith('team/collections/col-1/'))).toBe(
      true
    );

    // A stale etag loses the CAS.
    await expect(
      provider.putManifest(
        {
          format: 'restura-sync-manifest',
          version: 1,
          collectionId: 'col-1',
          revision: 2,
          updatedAt: '',
          objects: [],
        },
        { ifMatch: '"stale"' }
      )
    ).rejects.toBeInstanceOf(SyncConflictError);
    // An existing blob is reported to the engine, which verifies its content.
    const blobKey = [...bucket.store.keys()].find((k) => k.includes('/blobs/')) ?? '';
    await expect(
      provider.putObject(blobKey.slice('team/collections/col-1/'.length), new Uint8Array([1]))
    ).rejects.toBeInstanceOf(SyncBlobExistsError);
  });

  it('round-trips an encrypted collection through the Worker wire format', async () => {
    const bucket = memoryBucket();
    const location = {
      endpoint: 'https://s3.example.com',
      region: 'us-east-1',
      bucket: 'b',
      addressing: 'path' as const,
    };
    const credentials = { accessKeyId: 'AK', secretAccessKey: 'SK' };
    const viaWorker = createWorkerS3Transport({
      location,
      credentials,
      post: async (wire) =>
        toWireResponse(await bucket.transport(fromWireRequest(JSON.parse(JSON.stringify(wire))))),
    });
    const client = createS3Client({ transport: viaWorker });
    const kdf = await ensureSyncKdf(client, 'p');
    expect(kdf.iterations).toBe(600000);
    expect(await ensureSyncKdf(client, 'p')).toEqual(kdf);
    const keys = await deriveSyncKeys('pass phrase', kdf);
    const provider = new S3SyncProvider({ client, prefix: 'p', collectionId: 'c' });
    const binding = {
      collectionId: 'c',
      channel: 's3' as const,
      location: 's3://b/p',
      encrypt: true,
    };
    await syncCollection({
      provider,
      binding,
      collection: { id: 'c', name: 'Secret name', items: [item('hidden')] } as Collection,
      base: {},
      encryption: keys,
    });
    const stored = [...bucket.store.values()].map((v) => new TextDecoder().decode(v.body)).join();
    expect(stored).not.toMatch(/hidden|Secret name/);
    const pulled = await syncCollection({
      provider,
      binding,
      collection: { id: 'c', name: 'Secret name', items: [] } as Collection,
      base: {},
      encryption: keys,
    });
    expect(pulled.status === 'synced' && pulled.pulledCollection?.items.map((i) => i.name)).toEqual(
      ['hidden']
    );
  }, 20_000);

  it('refuses a hostile restura-sync.json before deriving a key', async () => {
    for (const kdf of [
      { name: 'PBKDF2-SHA256', iterations: 1, salt: 'AAAAAAAAAAAAAAAAAAAAAA' },
      { name: 'PBKDF2-SHA256', iterations: 600000, salt: '' },
      { name: 'PBKDF2-SHA256', iterations: 600000, salt: 'AAAA' },
      { name: 'PBKDF2-SHA256', iterations: 1e12, salt: 'AAAAAAAAAAAAAAAAAAAAAA' },
    ]) {
      const bucket = memoryBucket();
      bucket.store.set(`p/${SYNC_CONFIG_FILE}`, {
        etag: '"x"',
        body: new TextEncoder().encode(
          JSON.stringify({ format: 'restura-sync-config', version: 1, kdf })
        ),
      });
      const client = createS3Client({ transport: bucket.transport });
      await expect(readSyncKdf(client, 'p')).rejects.toThrow(/key settings/);
      await expect(ensureSyncKdf(client, 'p')).rejects.toThrow(/key settings/);
    }
  });

  it('probes conditional writes at bind time (I5)', async () => {
    const good = memoryBucket();
    await expect(
      probeConditionalWrites(createS3Client({ transport: good.transport }), 'p', 'Test S3')
    ).resolves.toBeUndefined();
    // The probe object is removed afterwards.
    expect([...good.store.keys()]).toEqual([]);
    // Concurrent probes use distinct keys, so one cannot fail the other.
    const shared = memoryBucket();
    const keys: string[] = [];
    const recording: S3Transport = async (req) => {
      if (req.method === 'PUT') keys.push(req.key);
      return shared.transport(req);
    };
    const client = createS3Client({ transport: recording });
    await Promise.all([
      probeConditionalWrites(client, 'p', 'Test S3'),
      probeConditionalWrites(client, 'p', 'Test S3'),
    ]);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((k) => /^p\/restura-sync-probe-[0-9a-f]{32}$/.test(k))).toBe(true);

    // A store that ignores If-None-Match / If-Match (accepts every PUT).
    const lax: S3Transport = async (req) =>
      req.method === 'PUT'
        ? { status: 200, etag: '"same"', body: new Uint8Array(0) }
        : { status: 404, body: new Uint8Array(0) };
    const err = await probeConditionalWrites(
      createS3Client({ transport: lax }),
      'p',
      'Lax Cloud'
    ).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe('cas-unsupported');
    expect((err as Error).message).toMatch(/^Lax Cloud did not honour If-None-Match/);
  });

  it('does not report a 409 on a blob PUT as an existing blob, and needs an ETag on the manifest PUT', async () => {
    const methods: string[] = [];
    const transport: S3Transport = async (req) => {
      methods.push(req.method);
      if (req.method === 'PUT' && req.key.includes('/blobs/')) {
        return { status: 409, body: new Uint8Array(0) };
      }
      if (req.method === 'PUT') return { status: 200, body: new Uint8Array(0) };
      return { status: 200, etag: '"h"', body: new Uint8Array(0) };
    };
    const provider = new S3SyncProvider({
      client: createS3Client({ transport, sleep: async () => {} }),
      prefix: 'p',
      collectionId: 'c1',
    });
    const blobErr = await provider
      .putObject(`blobs/${'a'.repeat(64)}`, new Uint8Array(1))
      .catch((e) => e);
    expect(isSyncBlobExistsError(blobErr)).toBe(false);
    expect((blobErr as Error).message).toMatch(/concurrent/i);
    methods.length = 0;
    const manifestErr = await provider
      .putManifest({ version: 1, revision: 1, updatedAt: '', writer: 'w', files: {} } as never, {
        ifMatch: null,
      })
      .catch((e) => e);
    expect((manifestErr as { code?: string }).code).toBe('bad-response');
    expect(methods).toEqual(['PUT']);
  });
});
