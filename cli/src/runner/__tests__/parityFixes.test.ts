import type * as Dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import type { Fetcher, FetcherRequest } from '@shared/protocol/types';
import type { AuthConfig, HttpRequest, SseRequest } from '@shared/types';
import { Agent } from 'undici';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatRequestLine } from '../../reporters/format';
import type { RequestRunResult } from '../../reporters/types';
import type { LoadedRequest } from '../collectionLoader';
import { oauth2TokenOptions, resolveOAuth2Token } from '../executors/auth';
import { executeHttp } from '../executors/http';
import { executeSse } from '../executors/sse';
import type { ExecuteOptions } from '../executors/types';
import { guardedLookup, guardedUndiciFetcher } from '../undiciFetcher';

const FAKE_DNS: Record<string, string> = {
  'internal.fake.test': '10.0.0.5',
  'metadata.fake.test': '169.254.169.254',
  'loop.fake.test': '127.0.0.1',
};

vi.mock('node:dns', async (importOriginal) => {
  const actual = await importOriginal<typeof Dns>();
  const lookup = ((hostname: string, options: unknown, callback?: unknown) => {
    const cb = (typeof options === 'function' ? options : callback) as (
      err: Error | null,
      address: unknown,
      family?: number
    ) => void;
    const address = FAKE_DNS[hostname];
    if (!address) return (actual.lookup as (...args: unknown[]) => void)(hostname, options, cb);
    if ((options as { all?: boolean } | undefined)?.all) return cb(null, [{ address, family: 4 }]);
    return cb(null, address, 4);
  }) as typeof Dns.lookup;
  return { ...actual, lookup, default: { ...actual, lookup } };
});

function httpItem(extra: Partial<HttpRequest> = {}): LoadedRequest {
  const request: HttpRequest = {
    id: 'h',
    name: 'h',
    type: 'http',
    method: 'GET',
    url: 'https://api.example.test/x',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...extra,
  };
  return { relativePath: 'h', folderPath: [], type: 'http', request };
}

function sseItem(url: string, params: SseRequest['params'] = []): LoadedRequest {
  const request: SseRequest = {
    id: 's',
    name: 's',
    type: 'sse',
    url,
    headers: [],
    params,
    auth: { type: 'none' },
  };
  return { relativePath: 's', folderPath: [], type: 'sse', request };
}

const baseOpts: ExecuteOptions = { vars: {}, timeoutMs: 2000, allowLocalhost: false };

const okFetcher = (seen: FetcherRequest[] = []): Fetcher =>
  vi.fn(async (req: FetcherRequest) => {
    seen.push(req);
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/plain' },
      text: async () => 'ok',
      contentLengthHeader: '2',
    };
  });

let server: Server;
let baseUrl: string;
const seenUrls: string[] = [];
const tokenBodies: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '/';
    seenUrls.push(url);
    if (url.startsWith('/gz') || url.startsWith('/multi') || url.startsWith('/br')) {
      const payload = Buffer.from(JSON.stringify({ hello: 'world' }));
      const body = url.startsWith('/gz')
        ? gzipSync(payload)
        : url.startsWith('/br')
          ? brotliCompressSync(payload)
          : gzipSync(deflateSync(payload));
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': url.startsWith('/gz')
          ? 'gzip'
          : url.startsWith('/br')
            ? 'br'
            : 'deflate, gzip',
        'content-length': String(body.length),
      });
      res.end(body);
      return;
    }
    if (url.startsWith('/token')) {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        tokenBodies.push(data);
        const refresh = data.includes('grant_type=refresh_token');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            access_token: refresh ? 'REFRESHED' : 'FRESH_CC',
            token_type: 'Bearer',
            expires_in: 3600,
            ...(refresh ? { refresh_token: 'ROTATED' } : {}),
          })
        );
      });
      return;
    }
    if (url.startsWith('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: hi\n\n');
      return;
    }
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seenUrls.length = 0;
  tokenBodies.length = 0;
});

describe('P-1 --allow-private-ips', () => {
  const lookup = (name: string, allowLocalhost: boolean, allowPrivateIps: boolean) =>
    new Promise<{ err: Error | null; address?: string }>((resolve) => {
      guardedLookup(allowLocalhost, 'Host', allowPrivateIps)(name, {}, ((
        err: Error | null,
        address: string
      ) => resolve({ err, address })) as never);
    });

  it('refuses a name resolving privately by default, allows it with the flag', async () => {
    expect((await lookup('internal.fake.test', false, false)).err).toBeInstanceOf(Error);
    const allowed = await lookup('internal.fake.test', false, true);
    expect(allowed.err).toBeNull();
    expect(allowed.address).toBe('10.0.0.5');
  });

  it('keeps cloud metadata blocked and loopback behind --allow-localhost', async () => {
    expect((await lookup('metadata.fake.test', true, true)).err).toBeInstanceOf(Error);
    expect((await lookup('loop.fake.test', false, true)).err).toBeInstanceOf(Error);
    expect((await lookup('loop.fake.test', true, false)).err).toBeNull();
  });

  it('http executor: private literal refused unless allowed; metadata never', async () => {
    const item = httpItem({ url: 'http://10.1.2.3/x' });
    const refused = await executeHttp(item, { ...baseOpts, fetcher: okFetcher() });
    expect(refused.passed).toBe(false);
    expect(refused.refused).toBe(true);
    const allowed = await executeHttp(item, {
      ...baseOpts,
      allowPrivateIps: true,
      fetcher: okFetcher(),
    });
    expect(allowed.status).toBe(200);
    const meta = await executeHttp(httpItem({ url: 'http://169.254.169.254/latest' }), {
      ...baseOpts,
      allowPrivateIps: true,
      fetcher: okFetcher(),
    });
    expect(meta.refused).toBe(true);
  });

  it('http executor: a public name that starts like a private range is allowed (P-11)', async () => {
    const out = await executeHttp(httpItem({ url: 'https://10.api.example.com/x' }), {
      ...baseOpts,
      fetcher: okFetcher(),
    });
    expect(out.status).toBe(200);
  });

  it('sse executor honours the flag for the URL guard', async () => {
    const blocked = await executeSse(sseItem('http://10.1.2.3/events'), baseOpts);
    expect(blocked.status).toBe(400);
  });
});

describe('P-2 Content-Encoding', () => {
  const fetchJson = (path: string) =>
    executeHttp(httpItem({ url: `${baseUrl}${path}` }), {
      ...baseOpts,
      allowLocalhost: true,
    });

  it.each([
    ['/gz', 'gzip'],
    ['/br', 'br'],
    ['/multi', 'deflate, gzip'],
  ])('decodes %s (%s) and drops content-encoding / content-length', async (path) => {
    const out = await fetchJson(path);
    expect(out.status).toBe(200);
    expect(out.responseBody).toBe('{"hello":"world"}');
    expect(out.responseHeaders?.['content-encoding']).toBeUndefined();
    expect(out.responseHeaders?.['content-length']).toBeUndefined();
    expect(out.bodyBytes).toBe('{"hello":"world"}'.length);
  });

  it('fetcher-level: a HEAD response keeps its representation headers', async () => {
    const res = await guardedUndiciFetcher(true)({
      url: `${baseUrl}/gz`,
      method: 'HEAD',
      headers: {},
      signal: new AbortController().signal,
    } as FetcherRequest);
    expect((res.headers as Record<string, string>)['content-encoding']).toBe('gzip');
    await res.text?.();
  });
});

describe('P-3 OAuth2 refresh', () => {
  const tokenOpts = () =>
    oauth2TokenOptions({
      ...baseOpts,
      allowLocalhost: true,
      oauth2TokenCache: new Map(),
    });

  const oauth = (o: Partial<NonNullable<AuthConfig['oauth2']>>): AuthConfig => ({
    type: 'oauth2',
    oauth2: {
      clientId: 'cid',
      clientSecret: 'sec',
      tokenUrl: `${baseUrl}/token`,
      accessToken: 'STALE',
      ...o,
    } as NonNullable<AuthConfig['oauth2']>,
  });

  it('refreshes an expired token with the refresh_token grant and keeps a rotated one', async () => {
    const opts = tokenOpts();
    const auth = oauth({ refreshToken: 'RT1', expiresAt: Date.now() - 1000 });
    const first = await resolveOAuth2Token(auth, {}, opts);
    expect(first?.oauth2?.accessToken).toBe('REFRESHED');
    expect(first?.oauth2?.refreshToken).toBe('ROTATED');
    expect(tokenBodies).toHaveLength(1);
    expect(tokenBodies[0]).toContain('grant_type=refresh_token');
    expect(tokenBodies[0]).toContain('refresh_token=RT1');
    // A second request in the run reuses the refreshed token, not the spent RT1.
    const second = await resolveOAuth2Token(auth, {}, opts);
    expect(second?.oauth2?.accessToken).toBe('REFRESHED');
    expect(tokenBodies).toHaveLength(1);
  });

  it('leaves an unexpired token alone', async () => {
    const auth = oauth({ refreshToken: 'RT1', expiresAt: Date.now() + 3_600_000 });
    expect(await resolveOAuth2Token(auth, {}, tokenOpts())).toBe(auth);
    expect(tokenBodies).toHaveLength(0);
  });

  it('re-fetches an expired client_credentials token', async () => {
    const auth = oauth({ grantType: 'client_credentials', expiresAt: Date.now() - 1000 });
    const out = await resolveOAuth2Token(auth, {}, tokenOpts());
    expect(out?.oauth2?.accessToken).toBe('FRESH_CC');
    expect(tokenBodies[0]).toContain('grant_type=client_credentials');
  });

  it('does not touch an expired interactive-grant token without a refresh token', async () => {
    const auth = oauth({ grantType: 'authorization_code', expiresAt: Date.now() - 1000 });
    expect(await resolveOAuth2Token(auth, {}, tokenOpts())).toBe(auth);
    expect(tokenBodies).toHaveLength(0);
  });
});

describe('P-5 token fetch uses the request dispatcher', () => {
  it('dials through the request-own dispatcher, not the run default', async () => {
    const dialled: string[] = [];
    const own = new Agent({
      connect: {
        lookup: ((host: string, _o: unknown, cb: (...a: unknown[]) => void) => {
          dialled.push(host);
          cb(null, [{ address: '127.0.0.1', family: 4 }]);
        }) as never,
      },
    });
    const port = new URL(baseUrl).port;
    const auth: AuthConfig = {
      type: 'oauth2',
      oauth2: {
        grantType: 'client_credentials',
        clientId: 'cid',
        clientSecret: 'sec',
        tokenUrl: `http://token.own-dispatcher.test:${port}/token`,
        accessToken: '',
      } as NonNullable<AuthConfig['oauth2']>,
    };
    const out = await resolveOAuth2Token(
      auth,
      {},
      oauth2TokenOptions({ ...baseOpts, allowLocalhost: true }, own)
    );
    expect(out?.oauth2?.accessToken).toBe('FRESH_CC');
    expect(dialled).toContain('token.own-dispatcher.test');
    await own.close();
  });
});

describe('P-6 terminal reporter redaction', () => {
  it('redacts credential-looking text in errorMessage', () => {
    const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789';
    const line = formatRequestLine({
      request: httpItem(),
      passed: false,
      status: 0,
      durationMs: 1,
      errorMessage: `upstream said Authorization: Bearer ${secret}`,
    } as unknown as RequestRunResult);
    expect(line).not.toContain(secret);
    expect(line).toContain('[REDACTED]');
  });
});

describe('P-8 SSE query handling', () => {
  it('keeps repeated params and typed bytes', async () => {
    const out = await executeSse(
      sseItem(`${baseUrl}/events?fixed=1`, [
        { id: '1', key: 'a', value: '1', enabled: true },
        { id: '2', key: 'a', value: '2', enabled: true },
        { id: '3', key: 'b', value: 'x%20y+z', enabled: true },
      ]),
      { ...baseOpts, allowLocalhost: true, sseDurationMs: 2000, sseMaxEvents: 1 }
    );
    expect(out.status).toBe(200);
    expect(seenUrls.at(-1)).toBe('/events?fixed=1&a=1&a=2&b=x%20y+z');
  });
});

describe('P-9 caller abort', () => {
  it('is reported as aborted, not a transport timeout', async () => {
    const hanging: Fetcher = (req) =>
      new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const ac = new AbortController();
    const pending = executeHttp(httpItem(), {
      ...baseOpts,
      timeoutMs: 10_000,
      fetcher: hanging,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 20);
    const out = await pending;
    expect(out.passed).toBe(false);
    expect(out.errorMessage).toBe('Request aborted');
    expect(out.transportError).toBeUndefined();
    expect(out.refused).toBeUndefined();
  });
});

describe('H-7 {{vars}} in header and query-param names', () => {
  it('resolves them like values', async () => {
    const seen: FetcherRequest[] = [];
    const out = await executeHttp(
      httpItem({
        url: 'https://api.example.test/x',
        headers: [{ id: 'h', key: '{{hname}}', value: 'v1', enabled: true }],
        params: [{ id: 'p', key: '{{pname}}', value: 'v2', enabled: true }],
      }),
      { ...baseOpts, vars: { hname: 'X-Dynamic', pname: 'dyn' }, fetcher: okFetcher(seen) }
    );
    expect(out.status).toBe(200);
    const req = seen[0]!;
    expect(req.url).toContain('?dyn=v2');
    const headers = req.headers as Record<string, string> | Headers;
    const get = (k: string) =>
      headers instanceof Headers ? headers.get(k) : (headers as Record<string, string>)[k];
    expect(get('X-Dynamic') ?? get('x-dynamic')).toBe('v1');
  });
});

describe('H-1 scheme-less URLs default like the app', () => {
  it('sends https:// for a public host and http:// for localhost', async () => {
    const seen: FetcherRequest[] = [];
    const pub = await executeHttp(httpItem({ url: 'api.example.test/x' }), {
      ...baseOpts,
      fetcher: okFetcher(seen),
    });
    expect(pub.status).toBe(200);
    expect(seen[0]?.url).toBe('https://api.example.test/x');

    const local = await executeHttp(httpItem({ url: 'localhost:3000/health' }), {
      ...baseOpts,
      allowLocalhost: true,
      fetcher: okFetcher(seen),
    });
    expect(local.status).toBe(200);
    expect(seen[1]?.url).toBe('http://localhost:3000/health');
  });
});
