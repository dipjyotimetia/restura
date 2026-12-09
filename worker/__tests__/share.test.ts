// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createShareBundle, openShareResponse } from '@shared/share';
import type { Collection } from '@shared/types';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    expect((await app.request('/api/share/expiredAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(410);
    expect(await store.get('expiredAAAAAAAAAAAAAAAAA')).toBeNull();
    expect((await app.request('/api/share/blockedAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(410);
    expect((await app.request('/api/share/unknownAAAAAAAAAAAAAAAAA', {}, ENV)).status).toBe(404);
    expect((await app.request('/api/share/..%2Fetc', {}, ENV)).status).toBe(404);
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
    expect(await store.sweepExpired(Date.now())).toBe(1);
    expect((await store.get('liveAAAAAAAAAAAAAAAAAAAA'))?.envelope).toBe('{}');
    expect(await store.get('oldAAAAAAAAAAAAAAAAAAAAA')).toBeNull();
    await store.delete('liveAAAAAAAAAAAAAAAAAAAA');
    expect(await readdir(dir)).toEqual([]);
    await expect(store.get('../escape')).rejects.toThrow();
  });
});
