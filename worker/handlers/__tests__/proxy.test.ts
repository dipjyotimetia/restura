// @vitest-environment node

import { READ_AHEAD } from '@shared/protocol/proxy-limits';
import {
  COOKIE_HOPS_SIDE_CHANNEL_HEADER,
  decodeCookieHopsSideChannel,
  decodeSetCookieSideChannel,
  SET_COOKIE_OMITTED_HEADER,
  SET_COOKIE_SIDE_CHANNEL_HEADER,
  SET_COOKIE_SIDE_CHANNEL_MAX_BYTES,
} from '@shared/protocol/set-cookie';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProxyHandler } from '../proxy';

// The CONNECT-proxy adapter is never exercised by these tests (no
// upstreamProxy in any request body). Inject a throwing stub so a regression
// that accidentally routes through it surfaces loudly.
const tcpProxyStub = {
  httpsViaConnectProxy: () => {
    throw new Error('httpsViaConnectProxy unexpectedly called in unit test');
  },
  httpViaProxy: () => {
    throw new Error('httpViaProxy unexpectedly called in unit test');
  },
};

const app = new Hono<{ Bindings: { ENVIRONMENT?: string } }>();
app.post('/proxy', createProxyHandler(tcpProxyStub));

function makeRequest(body: unknown, env: Record<string, string> = {}) {
  return app.request(
    '/proxy',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('proxy handler', () => {
  describe('valid GET request', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ hello: 'world' }), {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
          })
        )
      );
    });

    it('returns status, statusText, headers, data, and size', async () => {
      const res = await makeRequest({ method: 'GET', url: 'https://example.com/api' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json).toHaveProperty('status', 200);
      expect(json).toHaveProperty('statusText', 'OK');
      expect(json).toHaveProperty('headers');
      expect(json).toHaveProperty('data');
      expect(json).toHaveProperty('size');
    });
  });

  it("reports each redirect hop's cookies with the URL that set them", async () => {
    const first = new Headers({ location: 'https://example.com/home' });
    first.append('Set-Cookie', 'sid=abc; Path=/');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: first }))
      .mockResolvedValueOnce(new Response('home', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await makeRequest({ method: 'GET', url: 'https://example.com/login' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      finalUrl?: string;
      cookieHops?: Array<{ url: string; setCookies: string[] }>;
    };
    expect(json.finalUrl).toBe('https://example.com/home');
    expect(json.cookieHops).toEqual([
      { url: 'https://example.com/login', setCookies: ['sid=abc; Path=/'] },
    ]);
  });

  it('returns every upstream Set-Cookie as its own setCookies entry (#855)', async () => {
    const cookies = [
      'session=abc; Path=/; HttpOnly',
      'csrf=xyz; Expires=Wed, 21 Oct 2026 07:28:00 GMT',
      'pref=dark',
    ];
    const headers = new Headers({ 'content-type': 'text/plain' });
    for (const c of cookies) headers.append('Set-Cookie', c);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok', { status: 200, headers })));

    const res = await makeRequest({ method: 'GET', url: 'https://example.com/api' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { setCookies?: string[] };
    expect(json.setCookies).toEqual(cookies);
  });

  it('disallowed method CONNECT returns 400', async () => {
    const res = await makeRequest({ method: 'CONNECT', url: 'https://example.com/api' });
    expect(res.status).toBe(400);
  });

  describe('runtime method support (#857)', () => {
    it('passes an extension method through verbatim where the runtime accepts it (Node)', async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response('ok', { status: 207 }));
      vi.stubGlobal('fetch', fetchMock);
      const res = await makeRequest({ method: 'customVerb', url: 'https://example.com/dav' });
      expect(res.status).toBe(200);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'customVerb' });
    });

    it('returns a clear 400 when the runtime cannot send the method (workerd)', async () => {
      // workerd only accepts a fixed method list (GET…PATCH, PURGE, WebDAV,
      // QUERY, …) and throws `TypeError: Invalid HTTP method string` for any
      // other token — verified under Miniflare. Simulate that Request ctor.
      const RealRequest = globalThis.Request;
      class WorkerdRequest extends RealRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          if (init?.method === 'FOO') throw new TypeError('Invalid HTTP method string: FOO');
          super(input, init);
        }
      }
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('Request', WorkerdRequest);
      const res = await makeRequest({ method: 'FOO', url: 'https://example.com/x' });
      vi.stubGlobal('Request', RealRequest);
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string };
      expect(json.error).toMatch(/method FOO/);
      expect(json.error).toMatch(/desktop app or a self-hosted server/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('signs and sends the method the runtime will actually put on the wire', async () => {
      // workerd upper-cases registered methods (propFind → PROPFIND). Adopt
      // the runtime's form up front so SigV4/Digest sign what goes out.
      const RealRequest = globalThis.Request;
      class WorkerdRequest extends RealRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(input, {
            ...init,
            ...(init?.method === 'propFind' ? { method: 'PROPFIND' } : {}),
          });
        }
      }
      const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('Request', WorkerdRequest);
      const res = await makeRequest({ method: 'propFind', url: 'https://example.com/dav' });
      vi.stubGlobal('Request', RealRequest);
      expect(res.status).toBe(200);
      expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'PROPFIND' });
    });
  });

  it('malformed JSON body returns 400 with Malformed JSON error', async () => {
    const res = await app.request(
      '/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
      },
      {}
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/Malformed JSON/);
  });

  it('schema violation (missing required field) returns 400 with Invalid request body error', async () => {
    const res = await makeRequest({ url: 'https://example.com/api' }); // missing method
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/Invalid request body/);
    expect(json.error).toMatch(/method/i);
  });

  it('private IP 192.168.1.1 is blocked and returns 400 with Invalid URL error', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({ method: 'GET', url: 'http://192.168.1.1/' });
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/Invalid URL/i);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('localhost allowed in development with DEV_BYPASS_AUTH binding', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValue(new Response('{}', { status: 200, statusText: 'OK' }));
    vi.stubGlobal('fetch', mockFetch);

    // Per Task 2.6 unification: ENVIRONMENT=development alone no longer
    // relaxes allowLocalhost. Requires DEV_BYPASS_AUTH=true (or Miniflare).
    const res = await makeRequest(
      { method: 'GET', url: 'http://localhost:3000/' },
      { ENVIRONMENT: 'development', DEV_BYPASS_AUTH: 'true' }
    );
    expect(mockFetch).toHaveBeenCalled();
    expect(res.status).toBe(200);
  });

  it('localhost blocked in ENVIRONMENT=development WITHOUT DEV_BYPASS_AUTH', async () => {
    // Critical regression guard: a preview deploy that inherits
    // ENVIRONMENT=development MUST NOT relax SSRF guards.
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest(
      { method: 'GET', url: 'http://localhost:3000/' },
      { ENVIRONMENT: 'development' }
    );
    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('localhost blocked in production environment returns 400', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest(
      { method: 'GET', url: 'http://localhost:3000/' },
      { ENVIRONMENT: 'production' }
    );
    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('localhost blocked when no env is set', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({ method: 'GET', url: 'http://localhost:3000/' });
    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('routes the upstream call through the injected Node pinned fetch', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    const guard = vi.fn().mockRejectedValue(new Error('DNS blocked'));
    const guardedApp = new Hono<{
      Bindings: { ENVIRONMENT?: string; ALLOW_PRIVATE_IPS?: string };
    }>();
    guardedApp.post('/proxy', createProxyHandler(tcpProxyStub, guard));

    const res = await guardedApp.request(
      '/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'GET', url: 'https://attacker-controlled.example/api' }),
      },
      {}
    );

    expect(res.status).toBe(502);
    expect(guard).toHaveBeenCalledWith(
      expect.stringContaining('//attacker-controlled.example'),
      expect.anything(),
      {
        allowLocalhost: false,
        allowPrivateIPs: false,
      }
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('blocked request headers are not forwarded to upstream fetch', async () => {
    let capturedHeaders: Record<string, string> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((_url: string, opts: RequestInit) => {
        capturedHeaders = opts.headers as Record<string, string>;
        return Promise.resolve(new Response('{}', { status: 200, statusText: 'OK' }));
      })
    );

    await makeRequest({
      method: 'GET',
      url: 'https://example.com/api',
      headers: { host: 'evil.com', 'x-custom': 'keep-me' },
    });

    expect(capturedHeaders).toBeDefined();
    expect(capturedHeaders!['host']).toBeUndefined();
    expect(capturedHeaders!['x-custom']).toBe('keep-me');
  });

  it('response too large via content-length header returns 413', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('{}', {
          status: 200,
          statusText: 'OK',
          headers: { 'content-length': String(11 * 1024 * 1024) },
        })
      )
    );

    const res = await makeRequest({ method: 'GET', url: 'https://example.com/api' });
    expect(res.status).toBe(413);

    // Self-host raises the limit with MAX_RESPONSE_MB.
    const raised = new Hono();
    raised.post('/proxy', createProxyHandler(tcpProxyStub, undefined, undefined, 12 * 1024 * 1024));
    const allowed = await raised.request(
      '/proxy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'GET', url: 'https://example.com/api' }),
      },
      {}
    );
    expect(allowed.status).toBe(200);
  });

  it('hands the raised limit to a streamed reply and to an upstream proxy', async () => {
    const limit = 12 * 1024 * 1024;
    const viaProxy = vi.fn(async (..._args: unknown[]) => new Response('ok'));
    const raised = new Hono();
    raised.post(
      '/proxy',
      createProxyHandler(
        { httpsViaConnectProxy: viaProxy, httpViaProxy: viaProxy },
        undefined,
        undefined,
        limit
      )
    );
    const send = (extra: Record<string, unknown>) =>
      raised.request(
        '/proxy',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'GET', url: 'https://example.com/api', ...extra }),
        },
        {}
      );

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('ok', { headers: { 'x-restura-max-response-bytes': '1' } }))
    );
    const streamed = await send({ streamingMode: true });
    expect(streamed.headers.get('x-restura-max-response-bytes')).toBe(String(limit));

    const upstreamProxy = { host: 'proxy.example.com', port: 8080 };
    expect((await send({ upstreamProxy })).status).toBe(200);
    expect((await send({ upstreamProxy, url: 'http://example.com/api' })).status).toBe(200);
    // The shared core cuts at the limit; the fetcher may read a little past it.
    const readable = limit + READ_AHEAD;
    expect(viaProxy.mock.calls.map((call) => call[4])).toEqual([readable, readable]);
  });

  it('fetch AbortError returns 504', async () => {
    const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));

    const res = await makeRequest({ method: 'GET', url: 'https://example.com/api' });
    expect(res.status).toBe(504);
  });

  it('fetch network error returns 502', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network failure')));

    const res = await makeRequest({ method: 'GET', url: 'https://example.com/api' });
    expect(res.status).toBe(502);
  });

  describe('streaming proxy', () => {
    function streamingUpstream(headers: Headers) {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: a\n\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response(upstreamBody, { status: 200, headers }))
      );
    }

    it('never forwards upstream Set-Cookie as a real header; carries every cookie in the side channel (#855)', async () => {
      const cookies = [
        'session=abc; Path=/; HttpOnly',
        'csrf=xyz; Expires=Wed, 21 Oct 2037 07:28:00 GMT',
      ];
      const headers = new Headers({ 'content-type': 'text/event-stream' });
      for (const c of cookies) headers.append('Set-Cookie', c);
      streamingUpstream(headers);

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'text/event-stream' },
      });

      expect(res.status).toBe(200);
      // A real Set-Cookie here would be stored by the browser on the Restura origin.
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(decodeSetCookieSideChannel(res.headers.get(SET_COOKIE_SIDE_CHANNEL_HEADER))).toEqual(
        cookies
      );
      expect(await res.text()).toContain('data: a');
    });

    it('caps the cookie side channel and reports how many cookies were omitted', async () => {
      const headers = new Headers({ 'content-type': 'text/event-stream' });
      for (let i = 0; i < 60; i++)
        headers.append('Set-Cookie', `c${i}=${'v'.repeat(4096)}; Path=/`);
      streamingUpstream(headers);

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'text/event-stream' },
      });

      const value = res.headers.get(SET_COOKIE_SIDE_CHANNEL_HEADER) ?? '';
      expect(value.length).toBeLessThanOrEqual(SET_COOKIE_SIDE_CHANNEL_MAX_BYTES);
      const kept = decodeSetCookieSideChannel(value).length;
      expect(kept).toBeGreaterThan(0);
      expect(res.headers.get(SET_COOKIE_OMITTED_HEADER)).toBe(String(60 - kept));
    });

    it('drops an upstream-supplied side-channel header so upstreams cannot spoof cookies', async () => {
      streamingUpstream(
        new Headers({
          'content-type': 'text/event-stream',
          [SET_COOKIE_SIDE_CHANNEL_HEADER]: '["forged=1; Domain=example.org"]',
        })
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'text/event-stream' },
      });

      expect(res.headers.get(SET_COOKIE_SIDE_CHANNEL_HEADER)).toBeNull();
    });

    it('forwards a text/event-stream upstream as a streamed Response', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: a\n\n'));
          controller.enqueue(new TextEncoder().encode('data: b\n\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'text/event-stream' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'text/event-stream' },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const text = await res.text();
      expect(text).toContain('data: a');
      expect(text).toContain('data: b');
    });

    it('forwards an application/x-ndjson upstream as a streamed Response', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"a":1}\n'));
          controller.enqueue(new TextEncoder().encode('{"b":2}\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/x-ndjson' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/ndjson',
        headers: { Accept: 'application/x-ndjson' },
      });

      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('"a":1');
      expect(text).toContain('"b":2');
    });

    it('falls back to buffered path when Accept does not indicate streaming', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('{"hello":"world"}', {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/json',
        headers: { Accept: 'application/json' },
      });

      // Buffered path returns the worker's JSON envelope, not the raw body
      const json = (await res.json()) as { status: number; data: string };
      expect(json.status).toBe(200);
      expect(json.data).toContain('hello');
    });

    it('does not match Accept: text/event-stream-evil as streaming', async () => {
      // If the substring-based check were still in place, `text/event-stream-evil`
      // would be routed through the streaming pass-through (which skips the
      // buffered-response size cap). With proper token-parsing, this falls back
      // to the buffered path, which returns a Hono JSON envelope.
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('{"hello":"world"}', {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/api',
        headers: { Accept: 'text/event-stream-evil' },
      });

      // Buffered path uses Hono's c.json() which sets application/json.
      const contentType = res.headers.get('content-type') ?? '';
      expect(contentType).toMatch(/application\/json/);
      const json = (await res.json()) as { status: number; data: string };
      expect(json.status).toBe(200);
      expect(json.data).toContain('hello');
    });

    it('matches Accept: text/event-stream; q=0.9 as streaming (strips params)', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: x\n\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'text/event-stream' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'text/event-stream; q=0.9' },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const text = await res.text();
      expect(text).toContain('data: x');
    });

    it('matches second media type in a comma-separated Accept list', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: y\n\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'text/event-stream' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'application/json, text/event-stream' },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
    });

    it('matches uppercase Accept value (case-insensitive)', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: z\n\n'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'text/event-stream' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/sse',
        headers: { Accept: 'TEXT/EVENT-STREAM' },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
    });

    it('streamingMode flag forces the streaming path even for unknown content types', async () => {
      const upstreamBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('chunk1'));
          controller.close();
        },
      });
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(upstreamBody, {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'text/plain' },
          })
        )
      );

      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/raw',
        streamingMode: true,
      });

      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toBe('chunk1');
      // Marks the reply as the upstream's (not the proxy's own JSON error).
      expect(res.headers.get('x-restura-proxy-stream')).toBe('1');
    });

    it.each([
      ['GET', 204, 204],
      ['GET', 205, 205],
      // 304 is browser-actionable, so it goes out as 200 with the real status on the side channel.
      ['GET', 304, 200],
    ])(
      'streams %s %i (null upstream body) as status %i with no body, not a 502',
      async (method, status, wire) => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
        const res = await makeRequest({
          method,
          url: 'https://example.com/raw',
          streamingMode: true,
        });
        expect(res.status).toBe(wire);
        expect(res.headers.get('x-restura-upstream-status')).toBe(String(status));
        expect(res.headers.get('x-restura-proxy-stream')).toBe('1');
        expect(await res.text()).toBe('');
      }
    );

    it('streams a HEAD response (null upstream body) as its status with no body', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            new Response(null, { status: 200, headers: { 'content-length': '1234' } })
          )
      );
      const res = await makeRequest({
        method: 'HEAD',
        url: 'https://example.com/raw',
        streamingMode: true,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-restura-upstream-status')).toBe('200');
      expect(await res.text()).toBe('');
    });

    it('carries finalUrl and every hop cookie in the cookie-hops side channel', async () => {
      const first = new Headers({ location: 'https://example.com/home?q=1' });
      first.append('Set-Cookie', 'sid=abc; Path=/');
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 302, headers: first }))
        .mockResolvedValueOnce(
          new Response('data: a\n\n', {
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              // Forged by the upstream: must never reach the renderer.
              'x-restura-cookie-hops': encodeURIComponent('{"finalUrl":"https://evil.example/"}'),
            },
          })
        );
      vi.stubGlobal('fetch', fetchMock);
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/login',
        streamingMode: true,
      });
      expect(res.status).toBe(200);
      expect(decodeCookieHopsSideChannel(res.headers.get(COOKIE_HOPS_SIDE_CHANNEL_HEADER))).toEqual(
        {
          finalUrl: 'https://example.com/home',
          cookieHops: [{ url: 'https://example.com/login', setCookies: ['sid=abc; Path=/'] }],
        }
      );
      // The final response set none: no Set-Cookie side channel.
      expect(res.headers.get(SET_COOKIE_SIDE_CHANNEL_HEADER)).toBeNull();
    });

    it('omits the cookie-hops side channel when no redirect was followed', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            new Response('x', { status: 200, headers: { 'content-type': 'text/event-stream' } })
          )
      );
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/raw',
        streamingMode: true,
      });
      expect(res.headers.get(COOKIE_HOPS_SIDE_CHANNEL_HEADER)).toBeNull();
    });

    it('caps the cookie-hops side channel and counts what it dropped', async () => {
      const big = `big=${'x'.repeat(SET_COOKIE_SIDE_CHANNEL_MAX_BYTES)}`;
      const first = new Headers({ location: 'https://example.com/home' });
      first.append('Set-Cookie', big);
      first.append('Set-Cookie', 'small=1');
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(new Response(null, { status: 302, headers: first }))
          .mockResolvedValueOnce(
            new Response('x', { status: 200, headers: { 'content-type': 'text/event-stream' } })
          )
      );
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/login',
        streamingMode: true,
      });
      const raw = res.headers.get(COOKIE_HOPS_SIDE_CHANNEL_HEADER) ?? '';
      expect(raw.length).toBeLessThanOrEqual(SET_COOKIE_SIDE_CHANNEL_MAX_BYTES);
      expect(decodeCookieHopsSideChannel(raw).cookieHops).toEqual([
        { url: 'https://example.com/login', setCookies: ['small=1'] },
      ]);
      expect(res.headers.get(SET_COOKIE_OMITTED_HEADER)).toBe('1');
    });

    it('drops an upstream-sent stream marker and re-stamps its own', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('x', {
            status: 200,
            headers: { 'content-type': 'text/plain', 'x-restura-proxy-stream': 'forged' },
          })
        )
      );
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/raw',
        streamingMode: true,
      });
      expect(res.headers.get('x-restura-proxy-stream')).toBe('1');
    });

    it.each([
      [401, { 'www-authenticate': 'Basic realm="upstream"' }],
      [407, { 'proxy-authenticate': 'Basic realm="p"' }],
      [302, { location: 'https://evil.example/' }],
      [307, { location: '/elsewhere', refresh: '0; url=https://evil.example/' }],
    ])(
      'masks a streamed %i to 200 and withholds browser-actionable headers',
      async (status, headers) => {
        vi.stubGlobal(
          'fetch',
          vi.fn().mockResolvedValue(
            new Response('x', {
              status,
              statusText: 'Nope ünï',
              headers: { 'content-type': 'text/plain', ...headers },
            })
          )
        );
        const res = await makeRequest({
          method: 'GET',
          url: 'https://example.com/raw',
          streamingMode: true,
          redirectPolicy: { maxRedirects: 0 },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('x-restura-upstream-status')).toBe(String(status));
        for (const name of Object.keys(headers)) expect(res.headers.get(name)).toBeNull();
        const withheld = JSON.parse(res.headers.get('x-restura-upstream-headers') ?? '{}');
        if (status !== 407) expect(Object.keys(withheld).length).toBeGreaterThan(0);
        expect(withheld).not.toHaveProperty('proxy-authenticate');
      }
    );

    it('never forwards Clear-Site-Data, HSTS, Alt-Svc, Link or forged x-restura-* headers', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('x', {
            status: 500,
            headers: {
              'content-type': 'text/plain',
              'clear-site-data': '"*"',
              'strict-transport-security': 'max-age=31536000',
              'alt-svc': 'h3=":443"',
              link: '</x>; rel=preload',
              'public-key-pins': 'pin-sha256="x"',
              'x-restura-upstream-status': '200',
              'x-restura-upstream-headers': '{"location":"https://evil/"}',
              'x-custom': 'kept',
            },
          })
        )
      );
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/raw',
        streamingMode: true,
      });
      // Non-actionable statuses keep their real code.
      expect(res.status).toBe(500);
      expect(res.headers.get('x-restura-upstream-status')).toBe('500');
      for (const h of [
        'clear-site-data',
        'strict-transport-security',
        'alt-svc',
        'link',
        'public-key-pins',
      ]) {
        expect(res.headers.get(h)).toBeNull();
      }
      expect(res.headers.get('x-custom')).toBe('kept');
      const withheld = JSON.parse(res.headers.get('x-restura-upstream-headers') ?? '{}');
      expect(withheld).not.toHaveProperty('location');
      expect(withheld['clear-site-data']).toBe('"*"');
    });

    it('a streaming-mode validation failure carries no stream marker', async () => {
      const res = await makeRequest({
        method: 'GET',
        url: 'http://169.254.169.254/latest',
        streamingMode: true,
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.headers.get('x-restura-proxy-stream')).toBeNull();
    });

    // The upstream-proxy twins buffer to EOF, so a stream would show nothing
    // until the timeout: refuse the combination up front instead.
    it.each([
      ['streamingMode', { streamingMode: true }],
      ['Accept: text/event-stream', { headers: { Accept: 'text/event-stream' } }],
    ])('rejects %s through an upstream proxy with a clear 400', async (_label, extra) => {
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/events',
        upstreamProxy: { host: 'proxy.example.com', port: 8080 },
        ...extra,
      });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string };
      expect(json.error).toMatch(/upstream proxy/i);
      expect(res.headers.get('x-restura-proxy-stream')).toBeNull();
    });
  });

  describe('external vault secret references', () => {
    const externalRef = {
      kind: 'external',
      provider: 'aws-secrets-manager',
      profileId: 'prod',
      secretId: 'team/api-secret',
    };

    it.each([
      [
        'AWS SigV4 secret key',
        {
          type: 'aws-signature',
          awsSignature: {
            accessKey: 'AKID',
            secretKey: externalRef,
            region: 'us-east-1',
            service: 's3',
          },
        },
      ],
      ['digest password', { type: 'digest', digest: { username: 'u', password: externalRef } }],
    ])('refuses an unresolved %s with 400 without calling upstream', async (_name, auth) => {
      const upstream = vi.fn();
      vi.stubGlobal('fetch', upstream);
      const res = await makeRequest({ method: 'GET', url: 'https://example.com/api', auth });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string };
      expect(json.error).toMatch(/External vault secrets/);
      expect(upstream).not.toHaveBeenCalled();
    });
  });

  describe('desktop-only TLS knobs', () => {
    it('rejects serverCipherOrder=true with 400', async () => {
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/api',
        serverCipherOrder: true,
      });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string };
      expect(json.error).toMatch(/desktop-only/i);
    });

    it('rejects minTlsVersion with 400', async () => {
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/api',
        minTlsVersion: 'TLSv1.2',
      });
      expect(res.status).toBe(400);
    });

    it('rejects cipherSuites with 400', async () => {
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/api',
        cipherSuites: 'ECDHE-RSA-AES128-GCM-SHA256',
      });
      expect(res.status).toBe(400);
    });

    it('empty cipherSuites string is treated as unset (not rejected)', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(new Response('ok', { status: 200, statusText: 'OK', headers: {} }))
      );
      const res = await makeRequest({
        method: 'GET',
        url: 'https://example.com/api',
        cipherSuites: '',
      });
      expect(res.status).toBe(200);
    });
  });
});

describe('client disconnect propagates to the upstream fetch', () => {
  for (const streamingMode of [false, true]) {
    it(`aborting the incoming request aborts the upstream fetch (streamingMode=${streamingMode})`, async () => {
      let upstreamSignal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init: RequestInit) => {
          upstreamSignal = init.signal ?? undefined;
          return new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('The operation was aborted.', 'AbortError'))
            );
          });
        })
      );
      const client = new AbortController();
      const pending = app.request(
        new Request('http://localhost/proxy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'GET', url: 'https://example.com/slow', streamingMode }),
          signal: client.signal,
        }),
        undefined,
        {}
      );
      await vi.waitFor(() => expect(upstreamSignal).toBeDefined());
      client.abort();
      await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true), { timeout: 1000 });
      await pending;
    });
  }
});
