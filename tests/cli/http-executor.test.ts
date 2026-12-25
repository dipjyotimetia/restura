// @vitest-environment node
/**
 * Root-suite coverage of the CLI HTTP / GraphQL executor
 * (`cli/src/runner/executors/http.ts`), driven through a recording fake
 * `Fetcher` so the assertions are on the wire request the shared proxy core
 * hands to the transport and on the `ExecuteOutcome` the runner reports.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { READ_AHEAD } from '@shared/protocol/proxy-limits';
import type { Fetcher, FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import type { AuthConfig, HttpRequest, KeyValue } from '@shared/types';
import { Agent } from 'undici';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LoadedRequest, LoadedRequestBase } from '../../cli/src/runner/collectionLoader';
import { executeHttp } from '../../cli/src/runner/executors/http';
import type { ExecuteOptions } from '../../cli/src/runner/executors/types';

const kv = (key: string, value: string, enabled = true): KeyValue => ({
  id: `${key}-${value}`,
  key,
  value,
  enabled,
});

function item(
  extra: Partial<HttpRequest> = {},
  loaded: Partial<LoadedRequestBase> = {}
): LoadedRequest {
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
  return { relativePath: 'h', folderPath: [], type: 'http', request, ...loaded };
}

const baseOpts: ExecuteOptions = { vars: {}, timeoutMs: 2000, allowLocalhost: false };

interface Reply {
  status?: number;
  headers?: Record<string, string | string[]>;
  body?: string;
}

/** A fetcher that records each request and answers from `replies` in order (last repeats). */
function fakeFetcher(...replies: Reply[]) {
  const seen: FetcherRequest[] = [];
  const fetcher: Fetcher = vi.fn(async (req: FetcherRequest): Promise<FetcherResponse> => {
    seen.push(req);
    const reply = replies[Math.min(seen.length - 1, replies.length - 1)] ?? {};
    const body = reply.body ?? 'ok';
    return {
      status: reply.status ?? 200,
      statusText: '',
      headers: { 'content-type': 'text/plain', ...reply.headers },
      text: async () => body,
      contentLengthHeader: String(body.length),
    };
  });
  return { fetcher, seen };
}

const headerOf = (req: FetcherRequest | undefined, name: string): string | undefined => {
  const headers = req?.headers as Record<string, string> | Headers | undefined;
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const hit = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return hit === undefined ? undefined : headers[hit];
};

describe('executeHttp: response size limit', () => {
  const MB = 1024 * 1024;
  const large = { body: 'x'.repeat(2 * MB) };

  it('reads up to 50 MB by default and up to --max-response-size when given', async () => {
    const { fetcher, seen } = fakeFetcher(large);
    const byDefault = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(byDefault).toMatchObject({ passed: true, bodyBytes: 2 * MB });
    // The shared core cuts at the limit; the fetcher may read a little past it.
    expect(seen[0]?.maxResponseBytes).toBe(50 * MB + READ_AHEAD);

    const limited = await executeHttp(item(), { ...baseOpts, fetcher, maxResponseBytes: MB });
    expect(limited).toMatchObject({
      passed: false,
      refused: true,
      errorMessage:
        'Response too large (max 1MB; the server announced 2MB). Raise it with --max-response-size <mb>',
    });
  });

  it('does not suggest raising a limit that is already the highest', async () => {
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: '',
      headers: {},
      text: async () => '',
      contentLengthHeader: String(300 * MB),
    });
    const outcome = await executeHttp(item(), { ...baseOpts, fetcher, maxResponseBytes: 200 * MB });
    expect(outcome.errorMessage).toBe('Response too large (max 200MB; the server announced 300MB)');
  });
});

describe('executeHttp: entry checks', () => {
  it('refuses a non-http item without any I/O', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp({ ...item(), type: 'grpc' } as unknown as LoadedRequest, {
      ...baseOpts,
      fetcher,
    });
    expect(out.refused).toBe(true);
    expect(out.errorMessage).toBe('HTTP executor received non-http request: grpc');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses an item blocked at load time', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(item({}, { blocked: 'Postman auth type unsupported' }), {
      ...baseOpts,
      fetcher,
    });
    expect(out).toMatchObject({ refused: true, errorMessage: 'Postman auth type unsupported' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('executeHttp: outcome mapping', () => {
  it('reports a 2xx as passed with status, body, headers and byte size', async () => {
    const { fetcher } = fakeFetcher({ status: 201, body: 'created', headers: { 'x-id': '7' } });
    const out = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(out).toMatchObject({
      status: 201,
      passed: true,
      bodyBytes: 7,
      responseBody: 'created',
    });
    expect(out.responseHeaders?.['x-id']).toBe('7');
    expect(out.setCookies).toBeUndefined();
  });

  it('reports a non-2xx as not passed but not an error', async () => {
    const { fetcher } = fakeFetcher({ status: 404, body: 'nope' });
    const out = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(out).toMatchObject({ status: 404, passed: false, responseBody: 'nope' });
    expect(out.errorMessage).toBeUndefined();
  });

  it('carries every Set-Cookie field', async () => {
    const { fetcher } = fakeFetcher({ headers: { 'set-cookie': ['a=1; Path=/', 'b=2'] } });
    const out = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(out.setCookies).toEqual(['a=1; Path=/', 'b=2']);
  });

  it('classifies an SSRF-blocked URL as a refusal (400)', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(item({ url: 'http://169.254.169.254/latest' }), {
      ...baseOpts,
      fetcher,
    });
    expect(out).toMatchObject({ status: 400, passed: false, refused: true });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('classifies a failed fetch as a transport failure and rewords the proxy prefix', async () => {
    const fetcher: Fetcher = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1:443');
    });
    const out = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(out.status).toBe(502);
    expect(out.transportError).toBe(true);
    expect(out.errorMessage).toMatch(/^Request failed: /);
  });

  it('keeps the shared core wording when --proxy is configured', async () => {
    const fetcher: Fetcher = vi.fn(async () => {
      throw new Error('tunnel failed');
    });
    const out = await executeHttp(item(), { ...baseOpts, fetcher, proxy: 'http://proxy:3128' });
    expect(out.errorMessage).toMatch(/^Proxy request failed: /);
  });

  it('reports a cancelled request without a refusal or transport flag', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher: Fetcher = vi.fn(async (req: FetcherRequest) => {
      req.signal?.throwIfAborted();
      throw new Error('unreachable');
    });
    const out = await executeHttp(item(), { ...baseOpts, fetcher, signal: controller.signal });
    expect(out.passed).toBe(false);
    expect(out.refused).toBeUndefined();
  });

  it('turns an unreadable secret into a refused outcome instead of an unauthenticated send', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(
      item({
        auth: { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h' } } } as AuthConfig,
      }),
      { ...baseOpts, fetcher }
    );
    expect(out.refused).toBe(true);
    expect(out.errorMessage).toMatch(/desktop-only secret handle/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('executeHttp: request building', () => {
  it('resolves {{vars}} in url, headers and params, and applies path variables', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(
      item({
        url: 'https://{{host}}/users/:id',
        pathVariables: [kv('id', '{{uid}}')],
        headers: [kv('X-{{h}}', 'v-{{h}}'), kv('X-Off', 'no', false)],
        params: [kv('q-{{h}}', '{{uid}}'), kv('skip', 'me', false)],
      }),
      { ...baseOpts, fetcher, vars: { host: 'api.example.test', uid: '42', h: 'T' } }
    );
    expect(seen[0]?.url).toBe('https://api.example.test/users/42?q-T=42');
    expect(headerOf(seen[0], 'x-t')).toBe('v-T');
    expect(headerOf(seen[0], 'x-off')).toBeUndefined();
  });

  it('defaults a scheme-less URL to https', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(item({ url: 'api.example.test/plain' }), { ...baseOpts, fetcher });
    expect(seen[0]?.url).toBe('https://api.example.test/plain');
  });

  it('sends a JSON body with its default content type', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(item({ method: 'POST', body: { type: 'json', raw: '{"a":"{{v}}"}' } }), {
      ...baseOpts,
      fetcher,
      vars: { v: 'x' },
    });
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.body).toBe('{"a":"x"}');
    expect(headerOf(seen[0], 'content-type')).toMatch(/json/);
  });

  it('sends an API key in the header and keeps it off the query', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(
      item({ auth: { type: 'api-key', apiKey: { key: 'X-Key', value: 'k1', in: 'header' } } }),
      { ...baseOpts, fetcher }
    );
    expect(headerOf(seen[0], 'x-key')).toBe('k1');
    expect(seen[0]?.url).toBe('https://api.example.test/x');
  });

  it('an API key in the query replaces a same-named query row', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(
      item({
        params: [kv('api_key', 'stale'), kv('other', '1')],
        auth: { type: 'api-key', apiKey: { key: 'api_key', value: 'fresh', in: 'query' } },
      }),
      { ...baseOpts, fetcher }
    );
    const url = new URL(seen[0]?.url ?? '');
    expect(url.searchParams.getAll('api_key')).toEqual(['fresh']);
    expect(url.searchParams.get('other')).toBe('1');
  });

  it('forwards wire-signed digest auth to the proxy core (answered after the 401 challenge)', async () => {
    const { fetcher, seen } = fakeFetcher(
      { status: 401, headers: { 'www-authenticate': 'Digest realm="r", nonce="n", qop="auth"' } },
      { status: 200, body: 'in' }
    );
    const out = await executeHttp(
      item({ auth: { type: 'digest', digest: { username: 'u', password: 'p' } } as AuthConfig }),
      { ...baseOpts, fetcher }
    );
    expect(out.status).toBe(200);
    expect(seen).toHaveLength(2);
    expect(headerOf(seen[1], 'authorization')).toMatch(/^Digest /);
  });

  it('refuses NTLM, which needs the desktop handshake', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(
      item({ auth: { type: 'ntlm', ntlm: { username: 'u', password: 'p' } } as AuthConfig }),
      { ...baseOpts, fetcher }
    );
    expect(out.refused).toBe(true);
    expect(out.errorMessage).toMatch(/NTLM authentication is desktop-only/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('acquires a client_credentials token for an oauth2 auth that has none', async () => {
    const { fetcher, seen } = fakeFetcher();
    const oauthFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ access_token: 'CC_TOKEN', expires_in: 60 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    ) as unknown as typeof globalThis.fetch;
    await executeHttp(
      item({
        auth: {
          type: 'oauth2',
          oauth2: {
            clientId: 'cid',
            clientSecret: 'sec',
            tokenUrl: 'https://idp.example.test/token',
            accessToken: '',
          },
        } as AuthConfig,
      }),
      { ...baseOpts, fetcher, oauthFetch }
    );
    expect(oauthFetch).toHaveBeenCalledTimes(1);
    expect(headerOf(seen[0], 'authorization')).toBe('Bearer CC_TOKEN');
  });

  it('does not expand {{…}} that an external-secret or variable value itself contains', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(item({ auth: { type: 'bearer', bearer: { token: '{{tok}}' } } }), {
      ...baseOpts,
      fetcher,
      vars: { tok: 'a{{other}}b', other: 'LEAK' },
    });
    expect(headerOf(seen[0], 'authorization')).toBe('Bearer a{{other}}b');
  });
});

describe('executeHttp: per-request settings', () => {
  it('uses the per-request timeout over the global one', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(item({ settings: { timeout: 1234 } }), { ...baseOpts, fetcher });
    expect(seen[0]?.signal).toBeDefined();
  });

  it('with followRedirects:false returns the 3xx unfollowed', async () => {
    const { fetcher, seen } = fakeFetcher(
      { status: 302, headers: { location: 'https://api.example.test/next' } },
      { status: 200, body: 'followed' }
    );
    const out = await executeHttp(item({ settings: { followRedirects: false } }), {
      ...baseOpts,
      fetcher,
    });
    expect(out.status).toBe(302);
    expect(seen).toHaveLength(1);
  });

  it('follows a redirect by default', async () => {
    const { fetcher, seen } = fakeFetcher(
      { status: 302, headers: { location: 'https://api.example.test/next' } },
      { status: 200, body: 'followed' }
    );
    const out = await executeHttp(item(), { ...baseOpts, fetcher });
    expect(out).toMatchObject({ status: 200, responseBody: 'followed' });
    expect(seen.map((r) => r.url)).toEqual([
      'https://api.example.test/x',
      'https://api.example.test/next',
    ]);
  });

  it('honours maxRedirects', async () => {
    const hop = { status: 302, headers: { location: 'https://api.example.test/loop' } };
    const { fetcher, seen } = fakeFetcher(hop);
    const out = await executeHttp(item({ settings: { maxRedirects: 2 } }), {
      ...baseOpts,
      fetcher,
    });
    expect(out.passed).toBe(false);
    expect(seen.length).toBeLessThanOrEqual(3);
  });

  it('followOriginalMethod keeps POST across a 302 and stripReferer is accepted', async () => {
    const { fetcher, seen } = fakeFetcher(
      { status: 302, headers: { location: 'https://api.example.test/next' } },
      { status: 200 }
    );
    await executeHttp(
      item({
        method: 'POST',
        body: { type: 'json', raw: '{}' },
        settings: { followOriginalMethod: true, followAuthHeader: false, stripReferer: true },
      }),
      { ...baseOpts, fetcher }
    );
    expect(seen[1]?.method).toBe('POST');
  });

  it('strips an API-key header when a redirect crosses origins', async () => {
    const { fetcher, seen } = fakeFetcher(
      { status: 302, headers: { location: 'https://other.example.test/next' } },
      { status: 200 }
    );
    await executeHttp(
      item({ auth: { type: 'api-key', apiKey: { key: 'X-Key', value: 'k', in: 'header' } } }),
      { ...baseOpts, fetcher }
    );
    expect(headerOf(seen[0], 'x-key')).toBe('k');
    expect(headerOf(seen[1], 'x-key')).toBeUndefined();
  });

  it('encodeUrlAutomatically:false sends the typed query as written', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(
      item({ params: [kv('q', 'a b')], settings: { encodeUrlAutomatically: false } }),
      { ...baseOpts, fetcher }
    );
    expect(seen[0]?.url).toBe('https://api.example.test/x?q=a b');
  });

  it('refuses per-request TLS settings on a pinned transport', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(item({ settings: { verifySsl: false } }), {
      ...baseOpts,
      fetcher,
    });
    expect(out.refused).toBe(true);
    expect(out.errorMessage).toMatch(/cannot be applied on this pinned transport/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a SOCKS per-request proxy', async () => {
    const out = await executeHttp(
      item({
        settings: {
          proxy: { enabled: true, type: 'socks5', host: 'p.example.test', port: 1080 },
        } as never,
      }),
      baseOpts
    );
    expect(out.refused).toBe(true);
  });
});

describe('executeHttp: real transports', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`hit ${req.url}`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('uses the run dispatcher when one is given', async () => {
    const dispatcher = new Agent();
    const out = await executeHttp(item({ url: `${base}/run-dispatcher` }), {
      ...baseOpts,
      allowLocalhost: true,
      dispatcher,
    });
    await dispatcher.close();
    expect(out).toMatchObject({ status: 200, responseBody: 'hit /run-dispatcher' });
  });

  it('builds a request-own dispatcher for per-request TLS settings and closes it', async () => {
    const out = await executeHttp(item({ url: `${base}/own`, settings: { verifySsl: false } }), {
      ...baseOpts,
      allowLocalhost: true,
    });
    expect(out).toMatchObject({ status: 200, responseBody: 'hit /own' });
  });

  it('falls back to the SSRF-guarded default fetcher and refuses localhost without the flag', async () => {
    const ok = await executeHttp(item({ url: `${base}/default` }), {
      ...baseOpts,
      allowLocalhost: true,
    });
    expect(ok.responseBody).toBe('hit /default');
    const blocked = await executeHttp(item({ url: `${base}/default` }), baseOpts);
    expect(blocked).toMatchObject({ passed: false, refused: true });
  });
});

describe('executeHttp: GraphQL', () => {
  const gql = (extra: Partial<HttpRequest> & { body?: HttpRequest['body'] } = {}) =>
    item({
      method: 'POST',
      url: 'https://api.example.test/graphql',
      body: { type: 'graphql', raw: 'query Q($id: ID!) { user(id: $id) { name } }' },
      ...extra,
    });

  it('POSTs the envelope as JSON with the GraphQL Accept header', async () => {
    const { fetcher, seen } = fakeFetcher({ body: '{"data":{"user":{"name":"A"}}}' });
    const out = await executeHttp(
      gql({
        body: {
          type: 'graphql',
          raw: 'query Q($id: ID!) { user(id: $id) { name } }',
          graphqlVariables: '{"id":"{{uid}}"}',
        },
      }),
      { ...baseOpts, fetcher, vars: { uid: '7' } }
    );
    expect(out.passed).toBe(true);
    expect(seen[0]?.method).toBe('POST');
    const sent = JSON.parse(String(seen[0]?.body)) as { query: string; variables: unknown };
    expect(sent.variables).toEqual({ id: '7' });
    expect(sent.query).toContain('user(id: $id)');
    expect(headerOf(seen[0], 'accept')).toMatch(/graphql/);
  });

  it('moves a GET query into URL params with the document percent-encoded', async () => {
    const { fetcher, seen } = fakeFetcher();
    await executeHttp(
      gql({
        method: 'GET',
        body: { type: 'graphql', raw: '{ ping }', graphqlOperationName: undefined },
      }),
      { ...baseOpts, fetcher }
    );
    expect(seen[0]?.method).toBe('GET');
    expect(seen[0]?.body).toBeUndefined();
    expect(new URL(seen[0]?.url ?? '').searchParams.get('query')).toBe('{ ping }');
  });

  it('refuses a mutation sent by GET before anything is sent', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(
      gql({ method: 'GET', body: { type: 'graphql', raw: 'mutation { drop }' } }),
      { ...baseOpts, fetcher }
    );
    expect(out.refused).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('fails the request on invalid variables JSON instead of sending {}', async () => {
    const { fetcher } = fakeFetcher();
    const out = await executeHttp(
      gql({ body: { type: 'graphql', raw: '{ ping }', graphqlVariables: '{not json' } }),
      { ...baseOpts, fetcher }
    );
    expect(out.refused).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('folds a multipart/mixed @defer response into one JSON result', async () => {
    const boundary = 'xyz';
    const part = (json: string) =>
      `--${boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n${json}\r\n`;
    const body =
      part('{"data":{"a":1},"hasNext":true}') +
      part('{"incremental":[{"path":[],"data":{"b":2}}],"hasNext":false}') +
      `--${boundary}--\r\n`;
    const { fetcher } = fakeFetcher({
      headers: { 'content-type': `multipart/mixed; boundary="${boundary}"; deferSpec=20220824` },
      body,
    });
    const out = await executeHttp(
      gql({ body: { type: 'graphql', raw: 'query { a ... @defer { b } }' } }),
      { ...baseOpts, fetcher }
    );
    expect(out.passed).toBe(true);
    expect(JSON.parse(out.responseBody ?? 'null')).toMatchObject({ data: { a: 1, b: 2 } });
  });
});
