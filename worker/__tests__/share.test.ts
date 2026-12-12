// @vitest-environment node
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createShareBundle, openShareResponse, SHARE_TOMBSTONE_MS } from '@shared/share';
import type { Collection } from '@shared/types';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDeps, ShareStore } from '../adapters';
import { createApp } from '../app';
import type { Env } from '../env';
import { createShareRoutes, resetShareCreateLimiter } from '../handlers/share';
import { resetRateLimiter } from '../middleware/rateLimiter';
import { MemoryShareStore, R2ShareStore } from '../shared/share-store';
import { FsShareStore } from '../shared/share-store-fs';

const TOKEN = 'test-proxy-token-0123456789-abcdefghij';
const ENV: Partial<Env> = { ENVIRONMENT: 'production', WORKER_PROXY_TOKEN: TOKEN };
const AUTH = { 'X-Restura-Proxy-Token': TOKEN };

function deps(shareStore?: ShareStore): AppDeps {
  return {
    tcpProxy: {
      httpsViaConnectProxy: async () => new Response(null),
      httpViaProxy: async () => new Response(null),
    },
    websocketHandler: async (c) => c.text('ws'),
    ...(shareStore ? { shareStore } : {}),
  };
}

const collection = {
  id: 'c1',
  name: 'Shared',
  items: [],
  variables: [{ id: 'v', key: 'apiKey', value: 'plaintext-secret', enabled: true, secret: true }],
} as unknown as Collection;

async function envelope() {
  return createShareBundle(collection);
}

function create(app: Hono<{ Bindings: Env }>, body: unknown, env: Partial<Env> = ENV) {
  return app.request(
    '/api/share',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...AUTH },
      body: JSON.stringify(body),
    },
    env
  );
}

beforeEach(() => {
  resetRateLimiter();
  resetShareCreateLimiter();
});

describe('/api/share', () => {
  it('answers 501 when no share store is configured', async () => {
    const app = createApp(deps());
    const bundle = await envelope();
    const res = await create(app, { envelope: bundle.envelope, ttl: '7d' });
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchInlineSnapshot(`
      {
        "code": "not-enabled",
        "error": "sharing not enabled",
      }
    `);
    expect((await app.request('/api/share/AAAAAAAAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(501);
  });

  it('answers 501 when the collections.sync kill switch is off', async () => {
    const app = new Hono<{ Bindings: Env }>();
    const routes = createShareRoutes(
      () => new MemoryShareStore(),
      () => false
    );
    app.post('/api/share', routes.create);
    const res = await app.request('/api/share', { method: 'POST', body: '{}' }, ENV);
    expect(res.status).toBe(501);
  });

  it('creates, serves (publicly) and revokes a share', async () => {
    const store = new MemoryShareStore();
    const app = createApp(deps(store));
    const bundle = await envelope();
    const res = await create(app, { envelope: bundle.envelope, ttl: '1d' });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string; deleteToken: string; expiresAt: string };
    expect(created.id).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(created.deleteToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(created.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600 * 1000);

    // Stored: ciphertext + metadata only. No IP, no token plaintext.
    const record = await store.get(created.id);
    expect(Object.keys(record?.meta ?? {}).sort()).toMatchInlineSnapshot(`
      [
        "createdAt",
        "deleteTokenHash",
        "expiresAt",
        "size",
      ]
    `);
    expect(record?.meta.deleteTokenHash).not.toBe(created.deleteToken);
    expect(record?.envelope).not.toContain('plaintext-secret');

    // GET needs no proxy credential.
    const got = await app.request(`/api/share/${created.id}`, {}, ENV);
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toMatch(/^application\/json/);
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
    expect(got.headers.get('cache-control')).toBe('no-store');
    expect(await openShareResponse(await got.text(), bundle.keyFragment)).toContain('Shared');

    const wrong = await app.request(
      `/api/share/${created.id}`,
      { method: 'DELETE', headers: { ...AUTH, 'X-Restura-Delete-Token': 'x'.repeat(43) } },
      ENV
    );
    expect(wrong.status).toBe(403);
    const missing = await app.request(
      `/api/share/${created.id}`,
      { method: 'DELETE', headers: AUTH },
      ENV
    );
    expect(missing.status).toBe(401);
    const revoked = await app.request(
      `/api/share/${created.id}`,
      { method: 'DELETE', headers: { ...AUTH, 'X-Restura-Delete-Token': created.deleteToken } },
      ENV
    );
    expect(revoked.status).toBe(204);
    expect((await app.request(`/api/share/${created.id}`, {}, ENV)).status).toBe(404);
  });

  it('requires the proxy credential to create', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    const res = await app.request(
      '/api/share',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ envelope: bundle.envelope, ttl: '1d' }),
      },
      ENV
    );
    expect(res.status).toBe(401);
  });

  it.each([
    ['bad ttl', (e: unknown) => ({ envelope: e, ttl: '1y' })],
    ['extra envelope field', (e: object) => ({ envelope: { ...e, kid: 'x' }, ttl: '1d' })],
    ['plaintext instead of envelope', () => ({ envelope: { name: 'col' }, ttl: '1d' })],
    ['extra body field', (e: unknown) => ({ envelope: e, ttl: '1d', name: 'leak' })],
  ])('refuses %s with 400', async (_label, build) => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    const res = await create(app, build(bundle.envelope));
    expect(res.status).toBe(400);
  });

  it('refuses an oversized body with 413', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    const res = await create(app, {
      envelope: { ...bundle.envelope, ct: 'A'.repeat(1_600_000) },
      ttl: '1d',
    });
    expect(res.status).toBe(413);
  });

  it('answers 410 for expired and blocked shares, 404 for unknown or malformed ids', async () => {
    const store = new MemoryShareStore();
    const app = createApp(deps(store));
    const bundle = await envelope();
    const body = JSON.stringify(bundle.envelope);
    const now = Date.now();
    const meta = {
      size: body.length,
      createdAt: new Date(now - 10_000).toISOString(),
      deleteTokenHash: '0'.repeat(64),
    };
    await store.put('expiredAAAAAAAAAAAAAAAAA', body, {
      ...meta,
      expiresAt: new Date(now - 1000).toISOString(),
    });
    await store.put('blockedAAAAAAAAAAAAAAAAA', body, {
      ...meta,
      expiresAt: new Date(now + 60_000).toISOString(),
      blocked: true,
    });
    const expired = await app.request('/api/share/expiredAAAAAAAAAAAAAAAAA', {}, ENV);
    expect(expired.status).toBe(410);
    expect(await expired.json()).toMatchObject({ code: 'expired' });
    // Tombstone: still 410 (not 404) on later reads until the sweep window passes.
    expect((await app.request('/api/share/expiredAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(410);
    expect(await store.get('expiredAAAAAAAAAAAAAAAAA')).not.toBeNull();
    expect((await app.request('/api/share/blockedAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(410);
    const unknown = await app.request('/api/share/unknownAAAAAAAAAAAAAAAAA', {}, ENV);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: 'not-found' });
    expect((await app.request('/api/share/..%2Fetc', {}, ENV)).status).toBe(404);
  });

  it('does not spend the create budget on invalid bodies', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    for (let i = 0; i < 12; i++) {
      expect((await create(app, { envelope: bundle.envelope, ttl: 'nope' })).status).toBe(400);
    }
    expect((await create(app, { envelope: bundle.envelope, ttl: '1d' })).status).toBe(201);
  });

  it('enforces SHARE_MAX_CREATES_PER_DAY across all clients', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    const env = { ...ENV, SHARE_MAX_CREATES_PER_DAY: '2' };
    const from = (ip: string) =>
      app.request(
        '/api/share',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...AUTH },
          body: JSON.stringify({ envelope: bundle.envelope, ttl: '1d' }),
        },
        env
      );
    expect((await from('203.0.113.1')).status).toBe(201);
    expect((await from('203.0.113.2')).status).toBe(201);
    const over = await from('203.0.113.3');
    expect(over.status).toBe(429);
  });

  it('a failed store write does not spend the hourly create budget', async () => {
    // Hono logs the thrown store error before answering 500.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryShareStore();
    let failing = true;
    const put = store.put.bind(store);
    store.put = async (...args) => {
      if (failing) throw new Error('bucket unavailable');
      return put(...args);
    };
    const app = createApp(deps(store));
    const bundle = await envelope();
    for (let i = 0; i < 12; i++) {
      expect((await create(app, { envelope: bundle.envelope, ttl: '1d' })).status).toBe(500);
    }
    failing = false;
    expect((await create(app, { envelope: bundle.envelope, ttl: '1d' })).status).toBe(201);
    quiet.mockRestore();
  });

  it('a create refused by the daily cap keeps the client its hourly slot', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    const body = { envelope: bundle.envelope, ttl: '1d' };
    const capped = { ...ENV, SHARE_MAX_CREATES_PER_DAY: '1' };
    expect((await create(app, body, capped)).status).toBe(201);
    for (let i = 0; i < 9; i++) expect((await create(app, body, capped)).status).toBe(429);
    // Without the daily cap, 9 of the client's 10 hourly creates are left.
    for (let i = 0; i < 9; i++) expect((await create(app, body)).status).toBe(201);
    expect((await create(app, body)).status).toBe(429);
  });

  it('answers 501 with code not-enabled', async () => {
    const app = createApp(deps());
    const res = await app.request('/api/share/unknownAAAAAAAAAAAAAAAAA', {}, ENV);
    expect(await res.json()).toMatchObject({ code: 'not-enabled' });
  });

  it('limits creates to 10 per hour per principal', async () => {
    const app = createApp(deps(new MemoryShareStore()));
    const bundle = await envelope();
    for (let i = 0; i < 10; i++) {
      expect((await create(app, { envelope: bundle.envelope, ttl: '1d' })).status).toBe(201);
    }
    const limited = await create(app, { envelope: bundle.envelope, ttl: '1d' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    // Reads are not counted against the create budget.
    expect((await app.request('/api/share/unknownAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(404);
  });

  it('uses an R2 SHARE_BUCKET binding when no store is injected', async () => {
    const objects = new Map<string, { body: string; customMetadata: Record<string, string> }>();
    const bucket = {
      async put(key: string, body: string, opts: { customMetadata: Record<string, string> }) {
        objects.set(key, { body, customMetadata: opts.customMetadata });
      },
      async get(key: string) {
        const o = objects.get(key);
        return o ? { text: async () => o.body, customMetadata: o.customMetadata } : null;
      },
      async delete(key: string) {
        objects.delete(key);
      },
    };
    const app = createApp(deps());
    const env = { ...ENV, SHARE_BUCKET: bucket } as unknown as Env;
    const bundle = await envelope();
    const res = await create(app, { envelope: bundle.envelope, ttl: '30d' }, env);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect([...objects.keys()]).toEqual([`shares/${id}`]);
    expect(Object.keys(objects.get(`shares/${id}`)!.customMetadata).sort()).toMatchInlineSnapshot(`
      [
        "createdAt",
        "deleteTokenHash",
        "expiresAt",
        "size",
      ]
    `);
    expect((await app.request(`/api/share/${id}`, {}, env)).status).toBe(200);
    const store = new R2ShareStore(bucket as never);
    expect((await store.get(id))?.meta.size).toBeGreaterThan(0);
  });
});

describe('/api/share edge cases', () => {
  function bareApp(store: ShareStore | undefined) {
    const app = new Hono<{ Bindings: Env }>();
    const routes = createShareRoutes(
      () => store,
      () => true
    );
    app.post('/api/share', routes.create);
    app.get('/api/share/:id', routes.read);
    app.delete('/api/share/:id', routes.remove);
    // Mounted without `:id`, so the handlers see no id param at all.
    app.get('/api/share-noid', routes.read);
    app.delete('/api/share-noid', routes.remove);
    return app;
  }

  function post(app: Hono<{ Bindings: Env }>, body: unknown, ip: string, env: Partial<Env> = {}) {
    return app.request(
      '/api/share',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify(body),
      },
      env
    );
  }

  const expiredMeta = (expiresAt: number) => ({
    size: 2,
    createdAt: new Date(expiresAt - 60_000).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    deleteTokenHash: '0'.repeat(64),
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a valid envelope whose ciphertext is over the share size limit with 413', async () => {
    const app = bareApp(new MemoryShareStore());
    const bundle = await envelope();
    // Under the request byte cap, but decodes to more than MAX_SHARE_CIPHERTEXT_BYTES.
    const res = await post(
      app,
      { envelope: { ...bundle.envelope, ct: 'A'.repeat(1_400_000) }, ttl: '1d' },
      '203.0.113.9'
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Shared collection is too large' });
  });

  it('a failed store write gives back its daily slot too', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryShareStore();
    const put = store.put.bind(store);
    let failing = true;
    store.put = async (...args) => {
      if (failing) throw new Error('bucket unavailable');
      return put(...args);
    };
    const app = bareApp(store);
    const bundle = await envelope();
    const env = { SHARE_MAX_CREATES_PER_DAY: '1' };
    expect(
      (await post(app, { envelope: bundle.envelope, ttl: '1d' }, '203.0.113.9', env)).status
    ).toBe(500);
    failing = false;
    expect(
      (await post(app, { envelope: bundle.envelope, ttl: '1d' }, '203.0.113.9', env)).status
    ).toBe(201);
    expect(
      (await post(app, { envelope: bundle.envelope, ttl: '1d' }, '203.0.113.9', env)).status
    ).toBe(429);
    quiet.mockRestore();
  });

  it('ignores a daily cap of zero', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryShareStore();
    store.put = async () => {
      throw new Error('bucket unavailable');
    };
    const app = bareApp(store);
    const bundle = await envelope();
    const env = { SHARE_MAX_CREATES_PER_DAY: '0' };
    expect(
      (await post(app, { envelope: bundle.envelope, ttl: '1d' }, '203.0.113.9', env)).status
    ).toBe(500);
    quiet.mockRestore();
  });

  it('releasing slots after a failed write tolerates a limiter reset during the write', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = new MemoryShareStore();
    store.put = async () => {
      resetShareCreateLimiter();
      throw new Error('bucket unavailable');
    };
    const app = bareApp(store);
    const bundle = await envelope();
    const env = { SHARE_MAX_CREATES_PER_DAY: '5' };
    const res = await post(app, { envelope: bundle.envelope, ttl: '1d' }, '203.0.113.9', env);
    expect(res.status).toBe(500);
    quiet.mockRestore();
  });

  it('evicts idle principals once the create log passes 10,000 keys', async () => {
    const store: ShareStore = {
      put: async () => undefined,
      get: async () => null,
      delete: async () => undefined,
    };
    const app = bareApp(store);
    const bundle = await envelope();
    const body = { envelope: bundle.envelope, ttl: '1d' };
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    // An early principal that has gone idle by the time the log fills up.
    expect((await post(app, body, '198.51.100.1')).status).toBe(201);
    now.mockReturnValue(start + 2 * 60 * 60 * 1000);
    for (let i = 0; i < 10_000; i++) {
      const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
      expect((await post(app, body, ip)).status).toBe(201);
    }
  }, 60_000);

  it('deletes an expired share once its tombstone window has passed, even if the delete fails', async () => {
    const store = new MemoryShareStore();
    const id = 'tombAAAAAAAAAAAAAAAAAAAA';
    await store.put(id, '{}', expiredMeta(Date.now() - SHARE_TOMBSTONE_MS - 1000));
    const remove = vi.spyOn(store, 'delete');
    const app = bareApp(store);
    expect((await app.request(`/api/share/${id}`, {}, {})).status).toBe(410);
    expect(remove).toHaveBeenCalledWith(id);
    expect(await store.get(id)).toBeNull();

    await store.put(id, '{}', expiredMeta(Date.now() - SHARE_TOMBSTONE_MS - 1000));
    remove.mockRejectedValueOnce(new Error('bucket unavailable'));
    expect((await app.request(`/api/share/${id}`, {}, {})).status).toBe(410);
  });

  it('answers 404 when the route carries no id', async () => {
    const app = bareApp(new MemoryShareStore());
    expect((await app.request('/api/share-noid', {}, {})).status).toBe(404);
    const res = await app.request(
      '/api/share-noid',
      { method: 'DELETE', headers: { 'X-Restura-Delete-Token': 'x'.repeat(43) } },
      {}
    );
    expect(res.status).toBe(404);
  });

  it('answers 501 to a revoke when no store is configured', async () => {
    const app = bareApp(undefined);
    const res = await app.request(
      '/api/share/unknownAAAAAAAAAAAAAAAAA',
      { method: 'DELETE', headers: { 'X-Restura-Delete-Token': 'x'.repeat(43) } },
      {}
    );
    expect(res.status).toBe(501);
  });

  it('answers 404 to a revoke of a malformed or unknown id', async () => {
    const app = bareApp(new MemoryShareStore());
    const headers = { 'X-Restura-Delete-Token': 'x'.repeat(43) };
    expect((await app.request('/api/share/bad!id', { method: 'DELETE', headers }, {})).status).toBe(
      404
    );
    expect(
      (await app.request('/api/share/unknownAAAAAAAAAAAAAAAAA', { method: 'DELETE', headers }, {}))
        .status
    ).toBe(404);
  });
});

describe('FsShareStore', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'restura-share-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('stores ciphertext with a JSON sidecar and sweeps expired shares', async () => {
    const store = new FsShareStore(dir);
    const meta = {
      size: 2,
      createdAt: new Date().toISOString(),
      deleteTokenHash: 'f'.repeat(64),
    };
    await store.put('liveAAAAAAAAAAAAAAAAAAAA', '{}', {
      ...meta,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await store.put('oldAAAAAAAAAAAAAAAAAAAAA', '{}', {
      ...meta,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect((await readdir(dir)).sort()).toMatchInlineSnapshot(`
      [
        "liveAAAAAAAAAAAAAAAAAAAA.json",
        "liveAAAAAAAAAAAAAAAAAAAA.meta.json",
        "oldAAAAAAAAAAAAAAAAAAAAA.json",
        "oldAAAAAAAAAAAAAAAAAAAAA.meta.json",
      ]
    `);
    // Within the 7-day tombstone window the expired share stays (served as 410).
    expect(await store.sweepExpired(Date.now())).toBe(0);
    expect(await store.get('oldAAAAAAAAAAAAAAAAAAAAA')).not.toBeNull();
    expect(await store.sweepExpired(Date.now() + SHARE_TOMBSTONE_MS)).toBe(1);
    expect((await store.get('liveAAAAAAAAAAAAAAAAAAAA'))?.envelope).toBe('{}');
    expect(await store.get('oldAAAAAAAAAAAAAAAAAAAAA')).toBeNull();
    await store.delete('liveAAAAAAAAAAAAAAAAAAAA');
    expect(await readdir(dir)).toEqual([]);
    await expect(store.get('../escape')).rejects.toThrow();
  });

  it('treats corrupt metadata as missing and sweeps orphan bodies older than 1h', async () => {
    const store = new FsShareStore(dir);
    await writeFile(path.join(dir, 'corruptAAAAAAAAAAAAAAAAA.json'), '{}');
    await writeFile(path.join(dir, 'corruptAAAAAAAAAAAAAAAAA.meta.json'), '{not json');
    expect(await store.get('corruptAAAAAAAAAAAAAAAAA')).toBeNull();
    const app = createApp(deps(store));
    expect((await app.request('/api/share/corruptAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(404);

    await writeFile(path.join(dir, 'orphanAAAAAAAAAAAAAAAAAA.json'), '{}');
    await writeFile(path.join(dir, 'freshAAAAAAAAAAAAAAAAAAA.json'), '{}');
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(path.join(dir, 'orphanAAAAAAAAAAAAAAAAAA.json'), old, old);
    await store.sweepExpired(Date.now());
    const left = (await readdir(dir)).sort();
    expect(left).not.toContain('orphanAAAAAAAAAAAAAAAAAA.json');
    expect(left).toContain('freshAAAAAAAAAAAAAAAAAAA.json');
  });
});
