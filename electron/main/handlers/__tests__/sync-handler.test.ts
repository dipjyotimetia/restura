import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { consoleSink, type LogRecord, setLogSink } from '@shared/runtime/logger';
import type { Collection } from '@shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, payload: unknown) => Promise<unknown>;
const registered = new Map<string, IpcHandler>();
vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent' },
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => registered.set(channel, fn),
    removeHandler: (channel: string) => registered.delete(channel),
  },
}));

import { IPC } from '../../../shared/channels';
import { __setSecretStoreForTests } from '../../security/secret-handle-store';
import { setCollectionSyncGate } from '../../sync/collection-sync-gate';
import { __setS3SyncDepsForTests, registerS3SyncIPC, unregisterS3SyncIPC } from '../sync-handler';

const memory = new Map<string, { value: string; scope?: string; createdAt: number }>();
const fakeStore = {
  get: (key: string) => memory.get(key) as never,
  set: (key: string, value: unknown) => void memory.set(key, value as never),
  delete: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
  has: (key: string) => memory.has(key),
  get store() {
    return Object.fromEntries(memory.entries()) as never;
  },
};
const trustedEvent = {
  sender: { id: 11, isDestroyed: () => false, once: vi.fn() },
  senderFrame: { url: 'file:///app/dist/web/index.html' },
};

/** Path-style in-memory bucket behind a Fetcher, honouring conditional writes. */
function bucket(honourConditions = true) {
  const store = new Map<string, { body: Uint8Array; etag: string }>();
  const seen: FetcherRequest[] = [];
  let n = 0;
  const fetcher = async (req: FetcherRequest): Promise<FetcherResponse> => {
    seen.push(req);
    const url = new URL(req.url);
    const key = decodeURIComponent(url.pathname.replace(/^\/bkt\//, ''));
    const h = req.headers as Record<string, string>;
    const current = store.get(key);
    let status = 200;
    let body: Uint8Array = new Uint8Array(0);
    let etag: string | undefined;
    if (req.method === 'GET') {
      if (current) ({ body, etag } = current);
      else status = 404;
    } else if (req.method === 'PUT') {
      if (
        !honourConditions ||
        !(
          (h['if-none-match'] === '*' && current) ||
          (h['if-match'] && h['if-match'] !== current?.etag)
        )
      ) {
        etag = `"${++n}"`;
        store.set(key, { body: new Uint8Array(req.body as Uint8Array), etag });
      } else {
        status = 412;
      }
    }
    return {
      status,
      statusText: '',
      headers: new Headers(etag ? { etag } : {}),
      contentLengthHeader: String(body.byteLength),
      text: async () => new TextDecoder().decode(body),
      arrayBuffer: async () => body.slice().buffer,
    };
  };
  return { store, seen, fetcher };
}

const collection = (url: string) =>
  ({
    id: 'col-1',
    name: 'Desk',
    items: [
      {
        id: 'r1',
        name: 'Ping',
        type: 'request',
        request: {
          id: 'r1',
          name: 'Ping',
          type: 'http',
          method: 'GET',
          url,
          headers: [],
          params: [],
          body: { type: 'none' },
          auth: { type: 'none' },
        },
      },
    ],
  }) as unknown as Collection;

const bindInput = {
  collectionId: 'col-1',
  endpoint: 'http://127.0.0.1:9000',
  region: 'us-east-1',
  bucket: 'bkt',
  prefix: 'team',
  addressing: 'path',
  accessKeyId: 'AKIDDESK',
  secretAccessKey: 'DESKTOPSECRET',
  encrypt: false,
};

function ipc(channel: string, payload: unknown, event: unknown = trustedEvent) {
  const handler = registered.get(channel);
  if (!handler) throw new Error(`no handler ${channel}`);
  return handler(event, payload) as Promise<{
    ok: boolean;
    result?: Array<Record<string, unknown>> & Record<string, unknown>;
    error?: string;
  }>;
}

let dir: string;
let b: ReturnType<typeof bucket>;
let closed = 0;
const validations: Array<{ allowLocalhost: boolean; allowPrivateIPs: boolean }> = [];

beforeEach(async () => {
  memory.clear();
  __setSecretStoreForTests(fakeStore);
  dir = await mkdtemp(path.join(tmpdir(), 's3sync-'));
  b = bucket();
  closed = 0;
  validations.length = 0;
  __setS3SyncDepsForTests({
    dataDir: () => dir,
    makeFetcher: async (_url, validation) => {
      validations.push(validation);
      return { fetcher: (req) => b.fetcher(req), close: async () => void closed++ };
    },
  });
  // Main's sync gate (opt-in + kill switch), as the renderer pushes it.
  setCollectionSyncGate({ optIn: true, flag: true });
  registerS3SyncIPC();
});

afterEach(async () => {
  unregisterS3SyncIPC();
  __setSecretStoreForTests(null);
  await rm(dir, { recursive: true, force: true });
});

describe('desktop bucket sync IPC', () => {
  it('stores the secret as a main-owned handle and never returns it', async () => {
    const bound = await ipc(IPC.s3Sync.bind, bindInput);
    expect(bound.ok).toBe(true);
    expect(JSON.stringify(bound)).not.toContain('DESKTOPSECRET');
    expect(JSON.stringify(bound)).not.toContain('s3-sync:col-1');
    const onDisk = await readFile(path.join(dir, 'bindings.json'), 'utf8');
    expect(onDisk).not.toContain('DESKTOPSECRET');
    expect(
      [...memory.values()].some(
        (r) => r.value === 'DESKTOPSECRET' && r.scope === 'internal:s3-sync'
      )
    ).toBe(true);
    const listed = await ipc(IPC.s3Sync.list, {});
    expect(JSON.stringify(listed)).not.toMatch(/DESKTOPSECRET|Handle/);
  });

  it('syncs, persists the merge base in userData and signs every request', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const first = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    expect(first).toMatchObject({ ok: true, result: { status: 'synced', revision: 1 } });
    await expect(readFile(path.join(dir, 'base', 'col-1.json'), 'utf8')).rejects.toThrow();
    expect(
      await ipc(IPC.s3Sync.commit, {
        collectionId: 'col-1',
        commitToken: first.result?.commitToken,
      })
    ).toEqual({ ok: true, result: true });
    const base = JSON.parse(await readFile(path.join(dir, 'base', 'col-1.json'), 'utf8'));
    expect(Object.keys(base).sort()).toEqual(['opencollection.yml', 'ping.yaml']);
    expect(
      b.seen.every((r) =>
        /^AWS4-HMAC-SHA256 Credential=AKIDDESK\//.test(
          (r.headers as Record<string, string>).Authorization ?? ''
        )
      )
    ).toBe(true);

    const second = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/b'),
    });
    expect(second).toMatchObject({ ok: true, result: { status: 'synced', revision: 2 } });
    // Not acknowledged yet: the binding still reports revision 1.
    expect((await ipc(IPC.s3Sync.list, {})).result?.[0]).toMatchObject({ lastRevision: 1 });
    expect(
      await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: '0'.repeat(32) })
    ).toEqual({ ok: false, error: 'This sync result is out of date; sync again.' });
    await ipc(IPC.s3Sync.commit, {
      collectionId: 'col-1',
      commitToken: second.result?.commitToken,
    });
    const list = await ipc(IPC.s3Sync.list, {});
    expect(list.result?.[0]).toMatchObject({ collectionId: 'col-1', lastRevision: 2 });
  });

  it('refuses a passphrase that does not open the collection in the bucket, keeping the old one', async () => {
    const encrypted = { ...bindInput, encrypt: true, passphrase: 'correct horse' };
    const sync = () =>
      ipc(IPC.s3Sync.sync, { collectionId: 'col-1', collection: collection('Pets') });
    expect((await ipc(IPC.s3Sync.bind, encrypted)).ok).toBe(true);
    expect(await sync()).toMatchObject({ ok: true });
    const before = [...memory.entries()];
    expect(await ipc(IPC.s3Sync.bind, { ...encrypted, passphrase: 'correct house' })).toMatchObject(
      { ok: false, error: expect.stringMatching(/wrong passphrase/) }
    );
    expect([...memory.entries()]).toEqual(before);
    expect(await sync()).toMatchObject({ ok: true });
  });

  it('refuses a passphrase for a plain collection in the bucket', async () => {
    const sync = () =>
      ipc(IPC.s3Sync.sync, { collectionId: 'col-1', collection: collection('Pets') });
    expect((await ipc(IPC.s3Sync.bind, bindInput)).ok).toBe(true);
    expect(await sync()).toMatchObject({ ok: true });
    expect(
      await ipc(IPC.s3Sync.bind, { ...bindInput, encrypt: true, passphrase: 'correct horse' })
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/The bucket collection is not encrypted/),
    });
    expect(await sync()).toMatchObject({ ok: true });
  });

  it('rejects invalid input and unknown bindings without leaking', async () => {
    expect(await ipc(IPC.s3Sync.bind, { ...bindInput, bucket: 'Bad Bucket' })).toEqual({
      ok: false,
      error: 'The bucket name is not a valid S3 bucket name.',
    });
    expect(await ipc(IPC.s3Sync.bind, { ...bindInput, extra: 1 })).toEqual({
      ok: false,
      error: 'Invalid bucket sync request.',
    });
    expect(await ipc(IPC.s3Sync.bind, { ...bindInput, encrypt: true })).toMatchObject({
      ok: false,
    });
    const missing = await ipc(IPC.s3Sync.sync, {
      collectionId: 'nope',
      collection: collection('x'),
    });
    expect(missing).toMatchObject({ ok: false, error: expect.stringMatching(/not bound/) });
    const metadata = await ipc(IPC.s3Sync.bind, {
      ...bindInput,
      endpoint: 'http://169.254.169.254',
    });
    expect(metadata.ok).toBe(false);
  });

  it('probes conditional writes at bind and refuses a provider that ignores them', async () => {
    b = bucket(false);
    const refused = await ipc(IPC.s3Sync.bind, bindInput);
    expect(refused).toEqual({
      ok: false,
      error: expect.stringMatching(/^The S3 endpoint at 127\.0\.0\.1 did not honour If-None-Match/),
    });
    expect(await ipc(IPC.s3Sync.list, {})).toEqual({ ok: true, result: [] });
    expect(memory.size).toBe(0);
  });

  it('keeps the rollback state and merge base when an existing binding is re-bound', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const first = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: first.result?.commitToken });
    // e.g. new credentials after a key rotation: same location.
    await ipc(IPC.s3Sync.bind, { ...bindInput, secretAccessKey: 'ROTATED' });
    expect((await ipc(IPC.s3Sync.list, {})).result?.[0]).toMatchObject({ lastRevision: 1 });
    expect(await readFile(path.join(dir, 'base', 'col-1.json'), 'utf8')).toContain('ping.yaml');
    // A different location starts over.
    await ipc(IPC.s3Sync.bind, { ...bindInput, prefix: 'elsewhere' });
    expect((await ipc(IPC.s3Sync.list, {})).result?.[0]?.lastRevision).toBeUndefined();
  });

  it('uses the network settings the renderer sends and closes the pinned agent', async () => {
    await ipc(IPC.s3Sync.bind, {
      ...bindInput,
      network: { allowLocalhost: true, allowPrivateIPs: false },
    });
    await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
      network: { allowLocalhost: true, allowPrivateIPs: false },
    });
    expect(validations.every((v) => v.allowPrivateIPs === false)).toBe(true);
    expect(validations.length).toBeGreaterThan(0);
    expect(closed).toBe(validations.length);
    const refused = await ipc(IPC.s3Sync.bind, {
      ...bindInput,
      network: { allowLocalhost: false, allowPrivateIPs: false },
    });
    expect(refused.ok).toBe(false);
  });

  it('keeps the SSRF rejection reason from DNS pinning', async () => {
    __setS3SyncDepsForTests({
      makeFetcher: async () => {
        throw new Error('Host resolves to a blocked address (10.1.2.3)');
      },
    });
    const refused = await ipc(IPC.s3Sync.bind, bindInput);
    expect(refused).toEqual({
      ok: false,
      error: expect.stringContaining('Host resolves to a blocked address (10.1.2.3)'),
    });
  });

  it('cancels an in-flight sync through IPC', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    let started!: () => void;
    const hung = new Promise<void>((resolve) => {
      started = resolve;
    });
    b.fetcher = (req) =>
      new Promise((_resolve, reject) => {
        started();
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    const running = ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    await hung;
    expect(await ipc(IPC.s3Sync.cancel, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: true,
    });
    expect(await running).toEqual({ ok: false, error: 'Sync cancelled.' });
    // Nothing in flight: cancelling again is a no-op.
    expect(await ipc(IPC.s3Sync.cancel, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: false,
    });
  });

  it('only lets the window that started a sync cancel it, and cancels queued runs too', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    let started!: () => void;
    const hung = new Promise<void>((resolve) => {
      started = resolve;
    });
    b.fetcher = (req) =>
      new Promise((_resolve, reject) => {
        started();
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    const payload = { collectionId: 'col-1', collection: collection('https://api.test/a') };
    const first = ipc(IPC.s3Sync.sync, payload);
    const queued = ipc(IPC.s3Sync.sync, payload);
    await hung;
    const otherWindow = { ...trustedEvent, sender: { ...trustedEvent.sender, id: 99 } };
    expect(await ipc(IPC.s3Sync.cancel, { collectionId: 'col-1' }, otherWindow)).toEqual({
      ok: true,
      result: false,
    });
    expect(await ipc(IPC.s3Sync.cancel, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: true,
    });
    expect(await first).toEqual({ ok: false, error: 'Sync cancelled.' });
    expect(await queued).toEqual({ ok: false, error: 'Sync cancelled.' });
  });

  it('binding another bucket voids a sync that ran against the old one', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const payload = { collectionId: 'col-1', collection: collection('https://api.test/a') };
    const done = await ipc(IPC.s3Sync.sync, payload);
    let started!: () => void;
    const hung = new Promise<void>((resolve) => {
      started = resolve;
    });
    const working = b.fetcher;
    b.fetcher = (req) =>
      new URL(req.url).pathname.startsWith('/other/')
        ? working(req)
        : new Promise((_resolve, reject) => {
            started();
            req.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          });
    const running = ipc(IPC.s3Sync.sync, payload);
    await hung;
    expect((await ipc(IPC.s3Sync.bind, { ...bindInput, bucket: 'other' })).ok).toBe(true);
    expect(await running).toEqual({ ok: false, error: 'Sync cancelled.' });
    expect(
      await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: done.result?.commitToken })
    ).toEqual({ ok: false, error: 'This sync result is out of date; sync again.' });
    const listed = await ipc(IPC.s3Sync.list, {});
    expect(listed.result?.[0]).toMatchObject({ bucket: 'other' });
    expect(listed.result?.[0]).not.toHaveProperty('lastRevision');
  });

  it('a commit racing a bind to another bucket never writes the old merge base', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const done = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    await Promise.all([
      ipc(IPC.s3Sync.bind, { ...bindInput, bucket: 'other' }),
      ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: done.result?.commitToken }),
    ]);
    const listed = await ipc(IPC.s3Sync.list, {});
    expect(listed.result?.[0]).toMatchObject({ bucket: 'other' });
    expect(listed.result?.[0]).not.toHaveProperty('lastRevision');
    await expect(readFile(path.join(dir, 'base', 'col-1.json'), 'utf8')).rejects.toThrow();
  });

  it('a closed window cancels its runs and drops its uncommitted results', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const destroyed: Array<() => void> = [];
    const windowEvent = (id: number) => ({
      ...trustedEvent,
      sender: {
        id,
        isDestroyed: () => false,
        once: (name: string, fn: () => void) => {
          if (name === 'destroyed') destroyed.push(fn);
        },
      },
    });
    const payload = { collectionId: 'col-1', collection: collection('https://api.test/a') };
    // Window 21 finishes a sync but never acknowledges it.
    const done = await ipc(IPC.s3Sync.sync, payload, windowEvent(21));
    expect(done.ok).toBe(true);
    // Then starts another that hangs.
    let started!: () => void;
    const hung = new Promise<void>((resolve) => {
      started = resolve;
    });
    b.fetcher = (req) =>
      new Promise((_resolve, reject) => {
        started();
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    const running = ipc(IPC.s3Sync.sync, payload, windowEvent(21));
    await hung;
    expect(destroyed.length).toBeGreaterThan(0);
    for (const fn of destroyed) fn();
    expect(await running).toEqual({ ok: false, error: 'Sync cancelled.' });
    expect(
      await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: done.result?.commitToken })
    ).toEqual({ ok: false, error: 'This sync result is out of date; sync again.' });
  });

  it('ignores an invalid persisted binding and treats an invalid base as no base', async () => {
    const logs: LogRecord[] = [];
    setLogSink((record) => void logs.push(record));
    try {
      await ipc(IPC.s3Sync.bind, bindInput);
      const bindings = JSON.parse(await readFile(path.join(dir, 'bindings.json'), 'utf8'));
      bindings.broken = { collectionId: 'broken', bucket: 'SENTINEL-VALUE-123' };
      await writeFile(path.join(dir, 'bindings.json'), JSON.stringify(bindings));
      const listed = await ipc(IPC.s3Sync.list, {});
      expect((listed.result ?? []).map((b) => b.collectionId)).toEqual(['col-1']);

      // A corrupted merge base: the run is a 2-way merge, not a crash.
      await mkdir(path.join(dir, 'base'), { recursive: true });
      await writeFile(
        path.join(dir, 'base', 'col-1.json'),
        JSON.stringify({ 'a.yaml': { sha256: 1, content: 'SENTINEL-VALUE-123' } })
      );
      const run = await ipc(IPC.s3Sync.sync, {
        collectionId: 'col-1',
        collection: collection('https://api.test/a'),
      });
      expect(run).toMatchObject({ ok: true, result: { status: 'synced' } });
      expect(logs.length).toBeGreaterThan(0);
      expect(JSON.stringify(logs)).not.toContain('SENTINEL-VALUE-123');
    } finally {
      setLogSink(consoleSink);
    }
  });

  it('keeps a corrupted binding and unknown fields byte-for-byte across writes (ADR 0014)', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const file = path.join(dir, 'bindings.json');
    const stored = JSON.parse(await readFile(file, 'utf8'));
    stored['col-1'].futureField = { nested: [1, 'two'] };
    stored.broken = { collectionId: 'broken', bucket: 'SENTINEL', secretKeyHandle: 's3-sync:x' };
    stored.mismatched = { ...stored['col-1'], collectionId: 'other' };
    await writeFile(file, JSON.stringify(stored));
    const before = JSON.parse(await readFile(file, 'utf8'));

    expect(await ipc(IPC.s3Sync.bind, { ...bindInput, collectionId: 'col-2' })).toMatchObject({
      ok: true,
    });
    const run = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: run.result?.commitToken });
    await ipc(IPC.s3Sync.unbind, { collectionId: 'col-2' });
    // Re-binding the same location (new keys) keeps fields this build does not know.
    await ipc(IPC.s3Sync.bind, { ...bindInput, secretAccessKey: 'ROTATED' });

    const after = JSON.parse(await readFile(file, 'utf8'));
    expect(JSON.stringify(after.broken)).toBe(JSON.stringify(before.broken));
    expect(JSON.stringify(after.mismatched)).toBe(JSON.stringify(before.mismatched));
    expect(after['col-1'].futureField).toEqual({ nested: [1, 'two'] });
    expect(after['col-1'].lastRevision).toBeGreaterThan(0);
    expect(after['col-2']).toBeUndefined();
    const listed = await ipc(IPC.s3Sync.list, {});
    expect((listed.result ?? []).map((b) => b.collectionId)).toEqual(['col-1']);
    expect(listed.result?.[0]).not.toHaveProperty('futureField');
  });

  it('backs up an unreadable bindings file before a bind replaces it', async () => {
    const file = path.join(dir, 'bindings.json');
    await writeFile(file, '{not json');
    expect(await ipc(IPC.s3Sync.bind, bindInput)).toMatchObject({ ok: true });
    const names = await readdir(dir);
    const backup = names.find((n) => n.startsWith('bindings.json.unreadable-'));
    expect(backup).toBeDefined();
    expect(await readFile(path.join(dir, backup as string), 'utf8')).toBe('{not json');
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')))).toEqual(['col-1']);
  });

  it('gives the read-only list its own, larger rate budget', async () => {
    for (let i = 0; i < 200; i++) {
      expect(await ipc(IPC.s3Sync.list, {})).toMatchObject({ ok: true });
    }
    // Listing did not spend the budget bind / sync / commit share.
    expect(await ipc(IPC.s3Sync.bind, bindInput)).toMatchObject({ ok: true });
  });

  it('refuses an untrusted frame outright and answers a bad payload with the envelope', async () => {
    const untrusted = { ...trustedEvent, senderFrame: { url: 'https://evil.example/' } };
    await expect(ipc(IPC.s3Sync.list, {}, untrusted)).rejects.toThrow(/untrusted frame/);
    const bad = await ipc(IPC.s3Sync.bind, { ...bindInput, secretAccessKey: 7 });
    expect(bad).toEqual({ ok: false, error: 'Invalid bucket sync request.' });
    expect(JSON.stringify(bad)).not.toContain('DESKTOPSECRET');
  });

  it('commit is a no-op for a collection that was unbound meanwhile', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const run = await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    // The binding disappears between the run and its commit.
    await writeFile(path.join(dir, 'bindings.json'), '{}');
    expect(
      await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: run.result?.commitToken })
    ).toEqual({ ok: true, result: true });
    await expect(readFile(path.join(dir, 'base', 'col-1.json'), 'utf8')).rejects.toThrow();
  });

  it('reports a DNS or connect failure as unreachable, not as a blocked endpoint', async () => {
    __setS3SyncDepsForTests({
      makeFetcher: async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND minio.lan'), { code: 'ENOTFOUND' });
      },
    });
    const res = await ipc(IPC.s3Sync.bind, bindInput);
    expect(res).toEqual({
      ok: false,
      error: 'Could not reach the bucket endpoint (ENOTFOUND).',
    });
  });

  it('unbind deletes the handles and the base snapshot', async () => {
    await ipc(IPC.s3Sync.bind, { ...bindInput, sessionToken: 'TOKEN' });
    await ipc(IPC.s3Sync.sync, {
      collectionId: 'col-1',
      collection: collection('https://api.test/a'),
    });
    expect(await ipc(IPC.s3Sync.unbind, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: true,
    });
    expect(memory.size).toBe(0);
    await expect(readFile(path.join(dir, 'base', 'col-1.json'), 'utf8')).rejects.toThrow();
  });
});

describe("main's collection sync gate (ADR 0047)", () => {
  const OFF =
    'Collection sync is turned off. Turn it on in Settings → General → Collection sync and sharing.';
  const sync = () =>
    ipc(IPC.s3Sync.sync, { collectionId: 'col-1', collection: collection('https://api.test/a') });

  it('refuses bind, sync and commit while the user has not opted in', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    const requests = b.seen.length;
    setCollectionSyncGate({ optIn: false, flag: true });
    expect(await ipc(IPC.s3Sync.bind, bindInput)).toEqual({ ok: false, error: OFF });
    expect(await sync()).toEqual({ ok: false, error: OFF });
    expect(
      await ipc(IPC.s3Sync.commit, { collectionId: 'col-1', commitToken: 'a'.repeat(32) })
    ).toEqual({ ok: false, error: OFF });
    expect(b.seen.length).toBe(requests);
  });

  it('refuses them while the kill switch is off, even when opted in', async () => {
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(await ipc(IPC.s3Sync.bind, bindInput)).toEqual({
      ok: false,
      error: 'Collection sync is turned off for now. Try again later.',
    });
    expect(memory.size).toBe(0);
  });

  it('still lists, cancels and unbinds while off, so credentials can be removed', async () => {
    await ipc(IPC.s3Sync.bind, { ...bindInput, sessionToken: 'TOKEN' });
    setCollectionSyncGate({ optIn: false, flag: false });
    expect((await ipc(IPC.s3Sync.list, {})).ok).toBe(true);
    expect(await ipc(IPC.s3Sync.cancel, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: false,
    });
    expect(await ipc(IPC.s3Sync.unbind, { collectionId: 'col-1' })).toEqual({
      ok: true,
      result: true,
    });
    expect(memory.size).toBe(0);
  });

  it('closing the gate at runtime cancels running bucket syncs', async () => {
    await ipc(IPC.s3Sync.bind, bindInput);
    let started!: () => void;
    const hung = new Promise<void>((resolve) => {
      started = resolve;
    });
    b.fetcher = (req) =>
      new Promise((_resolve, reject) => {
        started();
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    const running = sync();
    await hung;
    setCollectionSyncGate({ optIn: true, flag: false });
    expect(await running).toEqual({ ok: false, error: 'Sync cancelled.' });
  });
});
