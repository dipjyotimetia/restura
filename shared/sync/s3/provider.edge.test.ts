import { describe, expect, it, vi } from 'vitest';
import { assertKdfParamsSafe, newKdfParams } from '../engine-crypto';
import { isSyncBlobExistsError } from '../engine-types';
import { SyncConflictError } from '../types';
import { type S3Client, S3ConcurrentWriteError, S3Error } from './client';
import {
  ensureSyncKdf,
  probeConditionalWrites,
  readSyncKdf,
  S3SyncProvider,
  s3ProviderLabel,
} from './provider';

const enc = (value: unknown) =>
  new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

function fakeClient(overrides: Partial<S3Client> = {}): S3Client {
  return {
    getObject: vi.fn(async () => null),
    headObject: vi.fn(async () => null),
    putObject: vi.fn(async () => ({ etag: '"e"' })),
    deleteObject: vi.fn(async () => undefined),
    listObjectsV2: vi.fn(async () => ({
      keys: [],
      isTruncated: false,
      nextContinuationToken: undefined,
    })),
    listAll: vi.fn(async () => []),
    ...overrides,
  };
}

const validManifest = {
  format: 'restura-sync-manifest',
  version: 1,
  collectionId: 'c1',
  revision: 3,
  updatedAt: '2026-01-01T00:00:00Z',
  objects: [{ path: 'a.yml', sha256: 'x', size: 1, encrypted: false }],
};

const provider = (client: S3Client) =>
  new S3SyncProvider({ client, prefix: 'team', collectionId: 'c1' });

const BLOB = `blobs/${'a'.repeat(43)}`;

describe('S3SyncProvider.getManifest', () => {
  it('returns null when there is no manifest yet', async () => {
    expect(await provider(fakeClient()).getManifest()).toBeNull();
  });

  it('parses a valid manifest with its ETag', async () => {
    const client = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc(validManifest), etag: '"m"' })),
    });
    expect(await provider(client).getManifest()).toEqual({ value: validManifest, etag: '"m"' });
    expect(client.getObject).toHaveBeenCalledWith('team/collections/c1/manifest.json', undefined);
  });

  it('refuses an oversized manifest and one without an ETag', async () => {
    const big = fakeClient({
      getObject: vi.fn(async () => ({ bytes: new Uint8Array(2 * 1024 * 1024 + 1), etag: '"m"' })),
    });
    await expect(provider(big).getManifest()).rejects.toMatchObject({ code: 'too-large' });
    const noEtag = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc(validManifest), etag: undefined })),
    });
    await expect(provider(noEtag).getManifest()).rejects.toMatchObject({ code: 'bad-response' });
  });

  it('refuses a manifest that is not JSON', async () => {
    const client = fakeClient({ getObject: vi.fn(async () => ({ bytes: enc('{'), etag: '"m"' })) });
    await expect(provider(client).getManifest()).rejects.toThrow('not JSON');
  });

  it.each([
    ['wrong format', { format: 'other' }],
    ['wrong version', { version: 2 }],
    ['another collection', { collectionId: 'c2' }],
    ['non-numeric revision', { revision: '3' }],
    ['fractional revision', { revision: 1.5 }],
    ['zero revision', { revision: 0 }],
    ['huge revision', { revision: 2 ** 31 + 1 }],
    ['missing updatedAt', { updatedAt: undefined }],
    ['objects not an array', { objects: {} }],
    ['null object entry', { objects: [null] }],
    ['object without encrypted flag', { objects: [{ path: 'a', sha256: 'x', size: 1 }] }],
  ])('refuses a manifest with %s', async (_label, patch) => {
    const client = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc({ ...validManifest, ...patch }), etag: '"m"' })),
    });
    await expect(provider(client).getManifest()).rejects.toThrow('not a Restura sync manifest');
  });

  it('refuses a JSON null manifest', async () => {
    const client = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc('null'), etag: '"m"' })),
    });
    await expect(provider(client).getManifest()).rejects.toMatchObject({ code: 'bad-response' });
  });
});

describe('S3SyncProvider objects', () => {
  it('refuses paths outside the blob store', async () => {
    const p = provider(fakeClient());
    await expect(p.getObject('../manifest.json')).rejects.toMatchObject({ code: 'invalid-config' });
    await expect(p.deleteObject('blobs/short')).rejects.toBeInstanceOf(S3Error);
  });

  it('reports a missing blob as not-found and returns existing bytes', async () => {
    await expect(provider(fakeClient()).getObject(BLOB)).rejects.toMatchObject({
      code: 'not-found',
      status: 404,
    });
    const bytes = new Uint8Array([1, 2]);
    const client = fakeClient({ getObject: vi.fn(async () => ({ bytes, etag: '"b"' })) });
    expect(await provider(client).getObject(BLOB)).toBe(bytes);
  });

  it('writes blobs with If-None-Match and forwards the signal', async () => {
    const client = fakeClient();
    const signal = new AbortController().signal;
    await provider(client).putObject(BLOB, new Uint8Array(1), signal);
    expect(client.putObject).toHaveBeenCalledWith(
      `team/collections/c1/${BLOB}`,
      new Uint8Array(1),
      {
        ifNoneMatch: '*',
        contentType: 'application/octet-stream',
        signal,
      }
    );
  });

  it('turns a precondition failure into SyncBlobExistsError and rethrows anything else', async () => {
    const exists = fakeClient({
      putObject: vi.fn(async () => {
        throw new SyncConflictError(null, null);
      }),
    });
    const err = await provider(exists)
      .putObject(BLOB, new Uint8Array(1))
      .catch((e: unknown) => e);
    expect(isSyncBlobExistsError(err)).toBe(true);

    const concurrent = fakeClient({
      putObject: vi.fn(async () => {
        throw new S3ConcurrentWriteError(null);
      }),
    });
    await expect(provider(concurrent).putObject(BLOB, new Uint8Array(1))).rejects.toBeInstanceOf(
      S3ConcurrentWriteError
    );

    const denied = new S3Error('access-denied', 'no');
    const failing = fakeClient({
      putObject: vi.fn(async () => {
        throw denied;
      }),
    });
    await expect(provider(failing).putObject(BLOB, new Uint8Array(1))).rejects.toBe(denied);
  });

  it('deletes by object key', async () => {
    const client = fakeClient();
    await provider(client).deleteObject(BLOB);
    expect(client.deleteObject).toHaveBeenCalledWith(`team/collections/c1/${BLOB}`, undefined);
  });

  it('updates the manifest with If-Match and returns the new ETag', async () => {
    const client = fakeClient({ putObject: vi.fn(async () => ({ etag: '"n"' })) });
    const signal = new AbortController().signal;
    const etag = await provider(client).putManifest(
      validManifest as never,
      { ifMatch: '"m"' },
      signal
    );
    expect(etag).toBe('"n"');
    expect(client.putObject).toHaveBeenCalledWith(
      'team/collections/c1/manifest.json',
      expect.any(Uint8Array),
      { contentType: 'application/json', ifMatch: '"m"', signal }
    );
  });
});

describe('restura-sync.json', () => {
  const kdf = newKdfParams();
  const config = {
    format: 'restura-sync-config',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', ...kdf },
  };

  it('reads valid params and refuses non-JSON or foreign configs', async () => {
    const ok = fakeClient({ getObject: vi.fn(async () => ({ bytes: enc(config), etag: '"c"' })) });
    expect(await readSyncKdf(ok, 'team')).toEqual(assertKdfParamsSafe(kdf));

    const notJson = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc('x'), etag: '"c"' })),
    });
    await expect(readSyncKdf(notJson, 'team')).rejects.toThrow('is not JSON');

    for (const bad of [
      { ...config, format: 'x' },
      { ...config, version: 2 },
      { ...config, kdf: { ...config.kdf, name: 'scrypt' } },
      { format: 'restura-sync-config', version: 1 },
    ]) {
      const client = fakeClient({
        getObject: vi.fn(async () => ({ bytes: enc(bad), etag: '"c"' })),
      });
      await expect(readSyncKdf(client, 'team')).rejects.toThrow('is not a Restura sync config');
    }
  });

  it('ensureSyncKdf returns existing params without writing', async () => {
    const client = fakeClient({
      getObject: vi.fn(async () => ({ bytes: enc(config), etag: '"c"' })),
    });
    expect(await ensureSyncKdf(client, 'team')).toEqual(kdf);
    expect(client.putObject).not.toHaveBeenCalled();
  });

  it('ensureSyncKdf creates params with If-None-Match when absent', async () => {
    const client = fakeClient();
    const signal = new AbortController().signal;
    const created = await ensureSyncKdf(client, 'team', signal);
    expect(created.iterations).toBeGreaterThan(0);
    expect(client.putObject).toHaveBeenCalledWith(
      'team/restura-sync.json',
      expect.any(Uint8Array),
      {
        ifNoneMatch: '*',
        contentType: 'application/json',
        signal,
      }
    );
  });

  it('ensureSyncKdf adopts the params of a writer that raced it', async () => {
    const getObject = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ bytes: enc(config), etag: '"c"' });
    const client = fakeClient({
      getObject,
      putObject: vi.fn(async () => {
        throw new SyncConflictError(null, null);
      }),
    });
    expect(await ensureSyncKdf(client, 'team')).toEqual(kdf);
  });

  it('ensureSyncKdf rethrows the conflict if the raced file is still absent, and other errors', async () => {
    const conflict = new SyncConflictError(null, null);
    const raced = fakeClient({
      putObject: vi.fn(async () => {
        throw conflict;
      }),
    });
    await expect(ensureSyncKdf(raced, 'team')).rejects.toBe(conflict);

    const denied = new S3Error('access-denied', 'no');
    const failing = fakeClient({
      putObject: vi.fn(async () => {
        throw denied;
      }),
    });
    await expect(ensureSyncKdf(failing, 'team')).rejects.toBe(denied);
  });
});

describe('probeConditionalWrites', () => {
  /** A client whose n-th PUT behaves as scripted ('ok' | 'conflict' | Error | 'no-etag'). */
  const scripted = (steps: Array<'ok' | 'conflict' | 'no-etag' | Error>) => {
    const putObject = vi.fn(async () => {
      const step = steps.shift() ?? 'ok';
      if (step === 'conflict') throw new SyncConflictError(null, null);
      if (step instanceof Error) throw step;
      return { etag: step === 'no-etag' ? undefined : '"p"' };
    });
    const deleteObject = vi.fn(async () => {
      throw new Error('no delete permission');
    });
    return fakeClient({ putObject, deleteObject });
  };

  it('needs an ETag on the first write and still cleans up (ignoring delete failures)', async () => {
    const client = scripted(['no-etag']);
    await expect(probeConditionalWrites(client, 'p', 'X')).rejects.toThrow(
      'X did not honour ETags'
    );
    expect(client.deleteObject).toHaveBeenCalled();
  });

  it('needs If-Match with a wrong ETag to fail', async () => {
    await expect(
      probeConditionalWrites(scripted(['ok', 'conflict', 'ok']), 'p', 'X')
    ).rejects.toThrow('X did not honour If-Match on');
  });

  it('needs If-Match with the current ETag to succeed', async () => {
    await expect(
      probeConditionalWrites(scripted(['ok', 'conflict', 'conflict', 'conflict']), 'p', 'X')
    ).rejects.toThrow('If-Match with a current ETag');
  });

  it('rethrows unrelated errors from the conditional checks', async () => {
    const boom = new S3Error('http', 'boom');
    await expect(probeConditionalWrites(scripted(['ok', boom]), 'p', 'X')).rejects.toBe(boom);
    const late = new S3Error('http', 'late');
    await expect(
      probeConditionalWrites(scripted(['ok', 'conflict', 'conflict', late]), 'p', 'X')
    ).rejects.toBe(late);
  });

  it('passes the signal on every request', async () => {
    const client = scripted(['ok', 'conflict', 'conflict', 'ok']);
    const signal = new AbortController().signal;
    await probeConditionalWrites(client, 'p', 'X', signal);
    for (const call of vi.mocked(client.putObject).mock.calls) {
      expect((call as unknown[])[2]).toMatchObject({ signal });
    }
    expect(client.deleteObject).toHaveBeenCalledWith(expect.any(String), signal);
  });
});

describe('s3ProviderLabel', () => {
  it.each([
    ['https://s3.eu-west-1.amazonaws.com', 'AWS S3'],
    ['https://acct.r2.cloudflarestorage.com', 'Cloudflare R2'],
    ['https://s3.us-west-004.backblazeb2.com', 'Backblaze B2'],
    ['https://s3.us-east-1.wasabisys.com', 'Wasabi'],
    ['https://storage.googleapis.com', 'Google Cloud Storage'],
    ['https://nyc3.digitaloceanspaces.com', 'DigitalOcean Spaces'],
    ['https://MinIO.Example.com:9000', 'The S3 endpoint at minio.example.com'],
    ['not a url', 'This S3 endpoint'],
    // Look-alike hosts must not borrow a provider's name.
    ['https://evilamazonaws.com', 'The S3 endpoint at evilamazonaws.com'],
    ['https://amazonaws.com.attacker.example', 'The S3 endpoint at amazonaws.com.attacker.example'],
    [
      'https://notr2.cloudflarestorage.com.evil',
      'The S3 endpoint at notr2.cloudflarestorage.com.evil',
    ],
    ['https://xdigitaloceanspaces.com', 'The S3 endpoint at xdigitaloceanspaces.com'],
  ])('%s → %s', (endpoint, label) => {
    expect(s3ProviderLabel(endpoint)).toBe(label);
  });
});
