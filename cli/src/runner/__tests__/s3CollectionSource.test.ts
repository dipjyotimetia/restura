import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { syncCollection } from '@shared/sync/engine';
import { deriveSyncKeys } from '@shared/sync/engine-crypto';
import { createS3Client, ensureSyncKdf, S3SyncProvider, type S3Transport } from '@shared/sync/s3';
import type { Collection } from '@shared/types';
import { describe, expect, it } from 'vitest';
import { loadCollection } from '../collectionLoader.js';
import {
  materializeS3Collection,
  parseS3CollectionUrl,
  pullS3CollectionFiles,
  registerTempDirCleanup,
} from '../s3CollectionSource.js';

const ENDPOINT = 'https://s3.example-storage.test';
const credentials = { accessKeyId: 'AK', secretAccessKey: 'SK' };

function bucket() {
  const store = new Map<string, Uint8Array>();
  const etags = new Map<string, string>();
  let n = 0;
  const transport: S3Transport = async (req) => {
    const current = store.get(req.key);
    if (req.method === 'GET') {
      return current
        ? { status: 200, etag: etags.get(req.key) as string, body: current }
        : { status: 404, body: new Uint8Array(0) };
    }
    if (req.method === 'PUT') {
      if (req.headers?.['if-none-match'] === '*' && current) {
        return { status: 412, body: new Uint8Array(0) };
      }
      store.set(req.key, req.body ?? new Uint8Array(0));
      etags.set(req.key, `"${++n}"`);
      return { status: 200, etag: `"${n}"`, body: new Uint8Array(0) };
    }
    return { status: 405, body: new Uint8Array(0) };
  };
  const writes: string[] = [];
  /** Path-style fetcher view of the same store (what the CLI talks to). */
  const fetcher = async (req: FetcherRequest): Promise<FetcherResponse> => {
    const url = new URL(req.url);
    expect(url.origin).toBe(ENDPOINT);
    expect((req.headers as Record<string, string>).Authorization).toMatch(/^AWS4-HMAC-SHA256 /);
    if (req.method !== 'GET') writes.push(req.method);
    const key = decodeURIComponent(url.pathname.replace(/^\/bkt\//, ''));
    const res = await transport({ method: req.method as 'GET', key });
    return {
      status: res.status,
      statusText: '',
      headers: new Headers(res.etag ? { etag: res.etag } : {}),
      contentLengthHeader: String(res.body.byteLength),
      text: async () => new TextDecoder().decode(res.body),
      arrayBuffer: async () => res.body.slice().buffer,
    };
  };
  return { transport, fetcher, writes };
}

const collection = {
  id: 'col-1',
  name: 'Bucket API',
  items: [
    {
      id: 'r1',
      name: 'Health',
      type: 'request',
      request: {
        id: 'r1',
        name: 'Health',
        type: 'http',
        method: 'GET',
        url: 'https://api.test/health',
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'none' },
      },
    },
  ],
} as unknown as Collection;

async function seed(b: ReturnType<typeof bucket>, passphrase?: string) {
  const client = createS3Client({ transport: b.transport });
  const provider = new S3SyncProvider({ client, prefix: 'team', collectionId: 'col-1' });
  const encryption = passphrase
    ? await deriveSyncKeys(passphrase, await ensureSyncKdf(client, 'team'))
    : undefined;
  const result = await syncCollection({
    provider,
    binding: { collectionId: 'col-1', channel: 's3', location: '', encrypt: Boolean(passphrase) },
    collection,
    base: {},
    ...(encryption ? { encryption } : {}),
  });
  expect(result.status).toBe('synced');
}

const opts = (b: ReturnType<typeof bucket>) => ({
  endpoint: ENDPOINT,
  region: 'us-east-1',
  pathStyle: true,
  credentials,
  fetcher: b.fetcher,
  env: {},
});

describe('s3 collection source', () => {
  it('parses s3:// URLs', () => {
    expect(parseS3CollectionUrl('s3://bkt/a/b/col-1')).toEqual({
      bucket: 'bkt',
      prefix: 'a/b',
      collectionId: 'col-1',
    });
    expect(parseS3CollectionUrl('s3://bkt/col-1').prefix).toBe('');
    expect(() => parseS3CollectionUrl('s3://bkt')).toThrow(/collectionId/);
  });

  it('pulls a plaintext collection read-only and loads it like a directory', async () => {
    const b = bucket();
    await seed(b);
    const { directory, cleanup } = await materializeS3Collection('s3://bkt/team/col-1', opts(b));
    try {
      expect((await readdir(directory)).sort()).toEqual(['health.yaml', 'opencollection.yml']);
      const loaded = await loadCollection(directory);
      expect(loaded.meta.name).toBe('Bucket API');
      expect(loaded.requests.map((r) => r.relativePath)).toEqual(['Health']);
      expect(await readFile(`${directory}/health.yaml`, 'utf8')).toContain('api.test/health');
    } finally {
      await cleanup();
    }
    expect(b.writes).toEqual([]);
  });

  it('decrypts with RESTURA_SYNC_PASSPHRASE and refuses without it', async () => {
    const b = bucket();
    await seed(b, 'cli passphrase');
    await expect(pullS3CollectionFiles('s3://bkt/team/col-1', opts(b))).rejects.toThrow(
      /RESTURA_SYNC_PASSPHRASE/
    );
    const files = await pullS3CollectionFiles('s3://bkt/team/col-1', {
      ...opts(b),
      env: { RESTURA_SYNC_PASSPHRASE: 'cli passphrase' },
    });
    expect(Object.keys(files).sort()).toEqual(['health.yaml', 'opencollection.yml']);
    await expect(
      pullS3CollectionFiles('s3://bkt/team/col-1', { ...opts(b), passphrase: 'wrong' })
    ).rejects.toThrow(/decrypt/i);
  }, 20_000);

  it('refuses an unencrypted manifest when a passphrase or --s3-require-encryption is given (I4)', async () => {
    const b = bucket();
    await seed(b);
    await expect(
      pullS3CollectionFiles('s3://bkt/team/col-1', { ...opts(b), passphrase: 'expected' })
    ).rejects.toThrow(/not encrypted/);
    await expect(
      pullS3CollectionFiles('s3://bkt/team/col-1', {
        ...opts(b),
        env: { RESTURA_SYNC_PASSPHRASE: 'expected' },
      })
    ).rejects.toThrow(/not encrypted/);
    await expect(
      pullS3CollectionFiles('s3://bkt/team/col-1', { ...opts(b), requireEncryption: true })
    ).rejects.toThrow(/not encrypted/);
  });

  it('reports a missing collection', async () => {
    const b = bucket();
    await expect(pullS3CollectionFiles('s3://bkt/team/nope', opts(b))).rejects.toThrow(
      /No synced collection/
    );
  });

  it('removes the temp directory on exit, SIGINT and SIGTERM', async () => {
    for (const event of ['exit', 'SIGINT', 'SIGTERM'] as const) {
      const directory = await mkdtemp(join(tmpdir(), 'restura-s3-test-'));
      const proc = new EventEmitter() as EventEmitter & { exit: (code: number) => void };
      const exits: number[] = [];
      proc.exit = (code) => void exits.push(code);
      registerTempDirCleanup(directory, proc as never);
      proc.emit(event, event === 'exit' ? 0 : event);
      expect(existsSync(directory)).toBe(false);
      // Nobody else handles the signal yet: keep the default (exit 128 + n).
      if (event !== 'exit') expect(exits).toEqual([event === 'SIGINT' ? 130 : 143]);
    }
  });

  it("leaves a signal to run's cooperative cancel instead of exiting", async () => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      const directory = await mkdtemp(join(tmpdir(), 'restura-s3-test-'));
      const proc = new EventEmitter() as EventEmitter & { exit: (code: number) => void };
      const exits: number[] = [];
      proc.exit = (code) => void exits.push(code);
      registerTempDirCleanup(directory, proc as never);
      // run.ts registers its own first-signal-cancels handler afterwards.
      const cancelled: string[] = [];
      proc.on(signal, () => void cancelled.push(signal));
      proc.emit(signal, signal);
      expect(existsSync(directory)).toBe(false);
      expect(cancelled).toEqual([signal]);
      expect(exits).toEqual([]);
    }
  });
});
