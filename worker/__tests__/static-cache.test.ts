import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { precompress } from '../../scripts/precompress-web.mjs';
import { serveSpaFiles } from '../middleware/staticCache';

const HTML = `<!doctype html><title>Restura</title>${'<p>hi</p>'.repeat(300)}`;
const JS = `export const x = '${'restura '.repeat(400)}';`;
let root: string;
let app: Hono;

const get = (url: string, headers: Record<string, string> = {}) =>
  app.request(`http://localhost${url}`, { headers });

describe('self-host static files', () => {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'restura-static-'));
    fs.mkdirSync(path.join(root, 'assets'));
    fs.writeFileSync(path.join(root, 'index.html'), HTML);
    fs.writeFileSync(path.join(root, 'assets/app-abc123.js'), JS);
    fs.writeFileSync(path.join(root, 'assets/tiny-abc123.js'), '1');
    fs.writeFileSync(path.join(root, 'icon.png'), 'png');
    await precompress(root);
    app = new Hono();
    app.use('/*', ...serveSpaFiles(path.relative(process.cwd(), root)));
    app.get('*', (c) => c.html('fallback'));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('serves the compressed copy the browser accepts', async () => {
    const br = await get('/assets/app-abc123.js', { 'accept-encoding': 'gzip, deflate, br' });
    expect(br.headers.get('content-encoding')).toBe('br');
    expect(br.headers.get('vary')).toContain('Accept-Encoding');
    expect(br.headers.get('content-type')).toContain('javascript');
    expect(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString()).toBe(JS);

    const gz = await get('/assets/app-abc123.js', { 'accept-encoding': 'gzip' });
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    expect(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString()).toBe(JS);

    const plain = await get('/assets/app-abc123.js');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.text()).toBe(JS);
  });

  it('serves files too small to compress as they are', async () => {
    const res = await get('/assets/tiny-abc123.js', { 'accept-encoding': 'br' });
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.text()).toBe('1');
  });

  it('caches hashed assets for good and nothing else', async () => {
    expect((await get('/assets/app-abc123.js')).headers.get('cache-control')).toContain(
      'immutable'
    );
    for (const url of ['/', '/index.html', '/icon.png']) {
      expect((await get(url)).headers.get('cache-control')).toBe('no-cache');
    }
    // A chunk from an older release falls through to the app shell.
    const missing = await get('/assets/gone-abc123.js');
    expect(await missing.text()).toBe('fallback');
    expect(missing.headers.get('cache-control')).toBeNull();
  });

  it('answers 304 while the content is unchanged', async () => {
    const first = await get('/', { 'accept-encoding': 'br' });
    const etag = first.headers.get('etag') ?? '';
    expect(etag).toMatch(/^".+"$/);
    for (const tag of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      const again = await get('/', { 'accept-encoding': 'br', 'if-none-match': tag });
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
      expect(again.headers.get('etag')).toBe(etag);
      expect(again.headers.get('content-length')).toBeNull();
    }
    expect((await get('/', { 'if-none-match': '"other"' })).status).toBe(200);
    // Each encoding is its own representation.
    expect((await get('/', { 'if-none-match': etag })).status).toBe(200);
  });
});
