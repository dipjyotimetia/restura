// @vitest-environment node
/**
 * Root-suite coverage of the CLI fetcher's SSRF-guarded DNS lookup, its
 * dispatcher / fetcher memoisation, Content-Encoding decoding at the fetcher
 * level and a few request-shaping edges
 * (`cli/src/runner/undiciFetcher.ts`).
 */
import type * as Dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { FetcherRequest } from '@shared/protocol/types';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createUndiciFetcher,
  guardedDefaultDispatcher,
  guardedLookup,
  guardedUndiciFetcher,
} from '../../cli/src/runner/undiciFetcher';

const dnsAnswers = vi.hoisted(() => ({
  table: {} as Record<string, { address: string; family: number }[] | Error>,
}));

vi.mock('node:dns', async (importOriginal) => {
  const real = await importOriginal<typeof Dns>();
  const lookup = (hostname: string, options: unknown, callback: unknown) => {
    const answer = dnsAnswers.table[hostname];
    const cb = (typeof options === 'function' ? options : callback) as (
      err: Error | null,
      records?: unknown
    ) => void;
    if (answer === undefined) {
      return (real.lookup as unknown as (...a: unknown[]) => void)(hostname, options, callback);
    }
    if (answer instanceof Error) return queueMicrotask(() => cb(answer));
    return queueMicrotask(() => cb(null, answer));
  };
  return { ...real, default: { ...real, lookup }, lookup };
});

type LookupResult = { err: Error | null; address: unknown; family?: number };

/** Run the guarded lookup in its two call shapes and collect what the callback got. */
function lookup(
  fn: ReturnType<typeof guardedLookup>,
  host: string,
  mode: 'all' | 'single' | 'callbackOnly'
): Promise<LookupResult> {
  return new Promise((resolve) => {
    const cb = (err: Error | null, address: unknown, family?: number) =>
      resolve({ err, address, family });
    if (mode === 'callbackOnly') {
      (fn as unknown as (h: string, done: typeof cb) => void)(host, cb);
    } else {
      fn(host, mode === 'all' ? { all: true } : {}, cb);
    }
  });
}

describe('guardedLookup', () => {
  afterEach(() => {
    dnsAnswers.table = {};
  });

  it('returns every record for an {all: true} lookup of a public address', async () => {
    dnsAnswers.table['pub.guard.test'] = [
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ];
    const out = await lookup(guardedLookup(false), 'pub.guard.test', 'all');
    expect(out.err).toBeNull();
    expect(out.address).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ]);
  });

  it('returns the first address and family for a single-address lookup', async () => {
    dnsAnswers.table['pub.guard.test'] = [{ address: '93.184.216.34', family: 4 }];
    const out = await lookup(guardedLookup(false), 'pub.guard.test', 'single');
    expect(out).toMatchObject({ err: null, address: '93.184.216.34', family: 4 });
  });

  it('accepts the (hostname, callback) call shape', async () => {
    dnsAnswers.table['pub.guard.test'] = [{ address: '93.184.216.34', family: 4 }];
    const out = await lookup(guardedLookup(false), 'pub.guard.test', 'callbackOnly');
    expect(out).toMatchObject({ err: null, address: '93.184.216.34' });
  });

  it('refuses a host that resolves to cloud metadata, whatever the flags', async () => {
    dnsAnswers.table['meta.guard.test'] = [{ address: '169.254.169.254', family: 4 }];
    const out = await lookup(guardedLookup(true, 'Host', true), 'meta.guard.test', 'single');
    expect(out.err).toBeInstanceOf(Error);
    expect(out.address).toBe('');
  });

  it('refuses when any of several answers is blocked and hands back an empty list for {all}', async () => {
    dnsAnswers.table['mixed.guard.test'] = [
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ];
    const out = await lookup(guardedLookup(false), 'mixed.guard.test', 'all');
    expect(out.err).toBeInstanceOf(Error);
    expect(out.address).toEqual([]);
  });

  it('refuses a private answer unless --allow-private-ips is set', async () => {
    dnsAnswers.table['priv.guard.test'] = [{ address: '10.1.2.3', family: 4 }];
    expect((await lookup(guardedLookup(false), 'priv.guard.test', 'single')).err).toBeInstanceOf(
      Error
    );
    const allowed = await lookup(guardedLookup(false, 'Host', true), 'priv.guard.test', 'single');
    expect(allowed).toMatchObject({ err: null, address: '10.1.2.3' });
  });

  it('keeps loopback behind --allow-localhost even with --allow-private-ips', async () => {
    dnsAnswers.table['loop.guard.test'] = [{ address: '127.0.0.1', family: 4 }];
    expect(
      (await lookup(guardedLookup(false, 'Host', true), 'loop.guard.test', 'single')).err
    ).toBeInstanceOf(Error);
    const ok = await lookup(guardedLookup(true), 'loop.guard.test', 'single');
    expect(ok).toMatchObject({ err: null, address: '127.0.0.1' });
  });

  it('reports an empty answer using the supplied label', async () => {
    dnsAnswers.table['empty.guard.test'] = [];
    const out = await lookup(guardedLookup(false, 'Proxy host'), 'empty.guard.test', 'single');
    expect(out.err?.message).toBe('Proxy host empty.guard.test did not resolve');
  });

  it('passes a resolver failure through, with the shape the caller asked for', async () => {
    dnsAnswers.table['down.guard.test'] = Object.assign(new Error('ENOTFOUND'), {
      code: 'ENOTFOUND',
    });
    const all = await lookup(guardedLookup(false), 'down.guard.test', 'all');
    expect(all.err?.message).toBe('ENOTFOUND');
    expect(all.address).toEqual([]);
    const single = await lookup(guardedLookup(false), 'down.guard.test', 'single');
    expect(single.err?.message).toBe('ENOTFOUND');
    expect(single.address).toBe('');
  });
});

describe('guardedDefaultDispatcher / guardedUndiciFetcher memoisation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns the same dispatcher and fetcher for the same flags, distinct ones for different flags', () => {
    expect(guardedDefaultDispatcher(false, false)).toBe(guardedDefaultDispatcher(false));
    expect(guardedDefaultDispatcher(false, false)).not.toBe(guardedDefaultDispatcher(true, false));
    expect(guardedUndiciFetcher(false, false)).toBe(guardedUndiciFetcher(false));
    expect(guardedUndiciFetcher(false, false)).not.toBe(guardedUndiciFetcher(true, false));
  });

  it('honours an environment proxy when the dispatcher is first built', () => {
    vi.stubEnv('HTTP_PROXY', '');
    vi.stubEnv('http_proxy', '');
    vi.stubEnv('HTTPS_PROXY', '');
    vi.stubEnv('https_proxy', 'http://proxy.guard.test:3128');
    // (true, true) is a key no other test in this file builds.
    const dispatcher = guardedDefaultDispatcher(true, true);
    expect(dispatcher.constructor.name).toBe('EnvProxyDispatcher');
    expect(guardedDefaultDispatcher(true, true)).toBe(dispatcher);
  });

  it('builds a plain Agent when no proxy variable is set', () => {
    vi.stubEnv('HTTP_PROXY', '');
    vi.stubEnv('http_proxy', '');
    vi.stubEnv('HTTPS_PROXY', '');
    vi.stubEnv('https_proxy', '');
    // (false, true) is likewise unique to this test.
    expect(guardedDefaultDispatcher(false, true).constructor.name).toBe('Agent');
  });
});

describe('createUndiciFetcher: response decoding and request shaping', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/gz') {
        const body = gzipSync('{"decoded":true}');
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'content-length': String(body.length),
        });
        res.end(body);
      } else if (req.url === '/gz-empty') {
        res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '0' });
        res.end();
      } else if (req.url === '/unknown') {
        res.writeHead(200, { 'content-encoding': 'compress', 'content-length': '3' });
        res.end('raw');
      } else {
        res.writeHead(200, { 'x-method': req.method ?? '' });
        res.end('plain');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const call = (path: string, extra: Partial<FetcherRequest> = {}) =>
    createUndiciFetcher()({
      url: `${base}${path}`,
      headers: {},
      signal: new AbortController().signal,
      ...extra,
    } as FetcherRequest);

  it('decodes a gzip body and drops the headers that described the encoded bytes', async () => {
    const res = await call('/gz', { method: 'GET' });
    expect(await res.text()).toBe('{"decoded":true}');
    const headers = res.headers as Record<string, string>;
    expect(headers['content-encoding']).toBeUndefined();
    expect(headers['content-length']).toBeUndefined();
    expect(res.contentLengthHeader).toBeNull();
  });

  it('treats a declared-empty encoded body as an empty decoded body', async () => {
    const res = await call('/gz-empty', { method: 'GET' });
    expect(await res.text()).toBe('');
    expect((res.headers as Record<string, string>)['content-encoding']).toBeUndefined();
  });

  it('leaves a body with an unsupported coding raw and keeps its headers', async () => {
    const res = await call('/unknown', { method: 'GET' });
    expect(await res.text()).toBe('raw');
    expect((res.headers as Record<string, string>)['content-encoding']).toBe('compress');
    expect(res.contentLengthHeader).toBe('3');
  });

  it('uses GET when the request names no method', async () => {
    const res = await call('/', {});
    expect((res.headers as Record<string, string>)['x-method']).toBe('GET');
    await res.text();
  });

  it('refuses a method the shared policy denies, naming it', async () => {
    await expect(call('/', { method: 'TRACE' })).rejects.toThrow(
      /Method TRACE not supported by CLI fetcher/
    );
  });

  it('names an unnamed multipart file part "file" with a default content type', async () => {
    const seen: string[] = [];
    const capture = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        seen.push(data);
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => capture.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(capture.address() as AddressInfo).port}/`;
    const form = new FormData();
    form.append('upload', new File(['bytes'], ''));
    const res = await createUndiciFetcher()({
      url,
      method: 'POST',
      headers: {},
      body: form,
      signal: new AbortController().signal,
    } as FetcherRequest);
    await res.text();
    capture.closeAllConnections();
    await new Promise<void>((resolve) => capture.close(() => resolve()));
    expect(seen[0]).toContain('name="upload"; filename="file"');
    expect(seen[0]).toContain('Content-Type: application/octet-stream');
  });
});
