import { describe, expect, it, vi } from 'vitest';
import { flattenHeaders as asRecord } from './header-utils';
import { executeHttpProxy, executeHttpProxyStreaming, MAX_RESPONSE_SIZE } from './http-proxy';
import type { Fetcher, FetcherResponse } from './types';

function makeFetcher(
  text: string,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json' },
  contentLength: string | null = String(text.length)
): Fetcher {
  return vi.fn(async () => ({
    status,
    statusText: 'OK',
    headers,
    text: async () => text,
    contentLengthHeader: contentLength,
  }));
}

describe('executeHttpProxy', () => {
  it('does not refuse a HEAD whose Content-Length exceeds the body cap', async () => {
    const fetcher = makeFetcher('', 200, {}, String(MAX_RESPONSE_SIZE * 2));
    const r = await executeHttpProxy(
      { method: 'HEAD', url: 'https://example.com/big.iso', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
  });

  it('still refuses a GET whose Content-Length exceeds the body cap', async () => {
    const fetcher = makeFetcher('', 200, {}, String(MAX_RESPONSE_SIZE * 2));
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/big.iso', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(413);
  });

  it('rejects disallowed methods', async () => {
    const fetcher = makeFetcher('');
    const r = await executeHttpProxy(
      { method: 'TRACE', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([executeHttpProxy, executeHttpProxyStreaming])(
    'names a header whose name cannot be sent (%o)',
    async (execute) => {
      const fetcher = makeFetcher('');
      const r = await execute(
        {
          method: 'GET',
          url: 'https://example.com/',
          headers: { 'my header': '1' },
          timeout: 1000,
        },
        fetcher,
        { allowLocalhost: false }
      );
      expect(r).toMatchObject({
        ok: false,
        status: 400,
        payload: { error: expect.stringContaining('Header name "my header" is not valid') },
      });
      expect(fetcher).not.toHaveBeenCalled();
    }
  );

  it('rejects invalid URL (private IP)', async () => {
    const fetcher = makeFetcher('');
    const r = await executeHttpProxy(
      { method: 'GET', url: 'http://10.0.0.1/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });

  it('passes sanitized headers to the fetcher', async () => {
    const fetcher = vi.fn(makeFetcher('{"x":1}'));
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://example.com/',
        headers: { Host: 'attacker.com', 'X-OK': 'yes' },
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    const headers = asRecord(arg!.headers);
    expect(headers.Host).toBeUndefined();
    expect(headers['X-OK']).toBe('yes');
  });

  it('returns the body and sanitized response headers', async () => {
    const fetcher = makeFetcher('{"x":1}', 201, {
      'content-type': 'application/json',
      'transfer-encoding': 'chunked',
    });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.response.status).toBe(201);
      expect(r.response.body).toBe('{"x":1}');
      expect(r.response.headers['content-type']).toBe('application/json');
      expect(r.response.headers['transfer-encoding']).toBeUndefined();
    }
  });

  it('rejects responses larger than MAX_RESPONSE_SIZE by content-length header', async () => {
    const fetcher = makeFetcher('', 200, {}, String(MAX_RESPONSE_SIZE + 1));
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(413);
  });

  it('rejects responses larger than MAX_RESPONSE_SIZE by buffered text length', async () => {
    const big = 'x'.repeat(MAX_RESPONSE_SIZE + 1);
    const fetcher = makeFetcher(big, 200, {}, null);
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(413);
  });

  it('aborts on timeout', async () => {
    const fetcher: Fetcher = (req) =>
      new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 50 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(504);
  });

  it('appends params to the URL', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://example.com/foo',
        params: { a: '1', b: 'two three' },
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    // spec.params carries opaque values (auth-added, main-materialized): fully
    // escaped, and a space is %20 — `+` would be read back as a literal plus by
    // OAuth1 signers and some servers.
    expect(fetcher.mock.calls[0]?.[0]?.url).toBe('https://example.com/foo?a=1&b=two%20three');
  });

  it('keeps the query folded into the URL byte-for-byte (+ : , / and %XX)', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://example.com/foo?tag=a&tag=b&q=a+b&t=10:30,x/y&e=%2B&s=two three',
        params: { k: 'v+1' },
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    expect(fetcher.mock.calls[0]?.[0]?.url).toBe(
      'https://example.com/foo?tag=a&tag=b&q=a+b&t=10:30,x/y&e=%2B&s=two%20three&k=v%2B1'
    );
  });

  it('validates the host, not the query length, of a URL carrying a long query', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    const r = await executeHttpProxy(
      { method: 'GET', url: `https://example.com/?query=${'a'.repeat(5000)}`, timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    const blocked = await executeHttpProxy(
      { method: 'GET', url: `http://10.0.0.1/?query=${'a'.repeat(5000)}`, timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(blocked.ok).toBe(false);
  });

  it('sends a GET body the user wrote, with its Content-Type', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://example.com/',
        bodyType: 'json',
        data: '{"a":1}',
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const sent = fetcher.mock.calls[0]?.[0];
    expect(sent?.body).toBe('{"a":1}');
    expect(asRecord(sent?.headers ?? {})['Content-Type']).toBe('application/json');
  });

  it('sends no body and no orphan Content-Type for a GET with an empty body editor', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', bodyType: 'json', data: '', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    const sent = fetcher.mock.calls[0]?.[0];
    expect(sent?.body).toBeUndefined();
    expect(Object.keys(asRecord(sent?.headers ?? {})).map((k) => k.toLowerCase())).not.toContain(
      'content-type'
    );
  });

  it('drops a HEAD body together with the headers describing it', async () => {
    const fetcher = vi.fn(makeFetcher(''));
    await executeHttpProxy(
      {
        method: 'HEAD',
        url: 'https://example.com/',
        headers: { 'Content-Type': 'application/json' },
        bodyType: 'json',
        data: '{"a":1}',
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const sent = fetcher.mock.calls[0]?.[0];
    expect(sent?.body).toBeUndefined();
    expect(asRecord(sent?.headers ?? {})['Content-Type']).toBeUndefined();
  });

  it('fails explicitly when a fetch()-backed host refuses a GET body', async () => {
    const fetcher: Fetcher = vi.fn(async (req) => {
      if (req.body !== undefined) {
        throw new TypeError('Request with GET/HEAD method cannot have body.');
      }
      return makeFetcher('{}')(req);
    });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', bodyType: 'text', data: 'x', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.payload.error).toMatch(/cannot send a request body with GET/);
    }
  });

  it('drops a hand-set boundary-less multipart Content-Type on a form-data body', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'POST',
        url: 'https://example.com/upload',
        headers: { 'content-type': 'multipart/form-data' },
        bodyType: 'form-data',
        formData: [{ name: 'a', value: '1' }],
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const sent = fetcher.mock.calls[0]?.[0];
    expect(sent?.body).toBeInstanceOf(FormData);
    expect(Object.keys(asRecord(sent?.headers ?? {})).map((k) => k.toLowerCase())).not.toContain(
      'content-type'
    );
  });

  it('passes body for POST methods and adds Content-Type if missing', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'POST',
        url: 'https://example.com/',
        bodyType: 'json',
        data: '{"a":1}',
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    expect(arg?.body).toBe('{"a":1}');
    expect(asRecord(arg!.headers)['Content-Type']).toBe('application/json');
  });

  it('respects existing Content-Type header (case-insensitive)', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'POST',
        url: 'https://example.com/',
        headers: { 'content-type': 'application/vnd.api+json' },
        bodyType: 'json',
        data: '{"a":1}',
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    const headers = asRecord(arg!.headers);
    expect(headers['content-type']).toBe('application/vnd.api+json');
    expect(headers['Content-Type']).toBeUndefined();
  });

  it('returns 502 on fetcher error', async () => {
    const fetcher: Fetcher = vi.fn(async () => {
      throw new Error('upstream gone');
    });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(502);
      expect(r.payload.error).toMatch(/upstream gone/);
    }
  });

  it('allows localhost when allowLocalhost: true', async () => {
    const fetcher = vi.fn(makeFetcher('ok'));
    const r = await executeHttpProxy(
      { method: 'GET', url: 'http://localhost:8080/', timeout: 1000 },
      fetcher,
      { allowLocalhost: true }
    );
    expect(r.ok).toBe(true);
    expect(fetcher).toHaveBeenCalled();
  });

  it('treats fetcher rejection with AbortError-named error as timeout (504), even without signal abort', async () => {
    const fetcher: Fetcher = async () => {
      const e = new Error('aborted by upstream library');
      e.name = 'AbortError';
      throw e;
    };
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(504);
  });
});

describe('executeHttpProxy with SigV4 auth', () => {
  it('signs the request and adds Authorization header before invoking fetcher', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      {
        method: 'POST',
        url: 'https://s3.amazonaws.com/bucket/key',
        bodyType: 'json',
        data: '{"k":"v"}',
        timeout: 1000,
        auth: {
          type: 'aws-signature',
          awsSignature: {
            accessKey: 'AKIAEXAMPLE',
            secretKey: 'secret',
            region: 'us-east-1',
            service: 's3',
          },
        },
      },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    const headers = asRecord(arg!.headers);
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//);
    expect(headers.Authorization).toMatch(/SignedHeaders=/);
    expect(headers.Authorization).toMatch(/Signature=[a-f0-9]{64}$/);
    expect(headers['X-Amz-Date']).toMatch(/^\d{8}T\d{6}Z$/);
    expect(headers['X-Amz-Content-Sha256']).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns 500 if auth signing throws (e.g., missing credentials)', async () => {
    const fetcher = vi.fn();
    const r = await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://s3.amazonaws.com/bucket/key',
        timeout: 1000,
        auth: {
          type: 'aws-signature',
          awsSignature: {
            accessKey: '',
            secretKey: '',
            region: '',
            service: '',
          },
        },
      },
      fetcher as unknown as Fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(500);
      expect(r.payload.error).toMatch(/auth signing/i);
    }
    // Fetcher should NOT have been called — signing failed before transport
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('skips auth for type === "none"', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000, auth: { type: 'none' } },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    const headers = asRecord(arg!.headers);
    expect(headers.Authorization).toBeUndefined();
    expect(headers['X-Amz-Date']).toBeUndefined();
  });

  it('a wire-signed auth header replaces a user header of the same name in any casing', async () => {
    const send = async (
      headers: Record<string, string>,
      auth: NonNullable<Parameters<typeof executeHttpProxy>[0]['auth']>
    ) => {
      const fetcher = vi.fn(makeFetcher('{}'));
      await executeHttpProxy(
        { method: 'GET', url: 'https://s3.amazonaws.com/b/k', timeout: 1000, headers, auth },
        fetcher,
        { allowLocalhost: false }
      );
      return asRecord(fetcher.mock.calls[0]?.[0]?.headers);
    };
    const sigv4 = await send(
      { authorization: 'Bearer stale', 'x-amz-date': '19990101T000000Z', 'X-Trace': 't' },
      {
        type: 'aws-signature',
        awsSignature: { accessKey: 'AK', secretKey: 's', region: 'us-east-1', service: 's3' },
      }
    );
    const names = Object.keys(sigv4).map((k) => k.toLowerCase());
    expect(names.filter((n) => n === 'authorization')).toHaveLength(1);
    expect(names.filter((n) => n === 'x-amz-date')).toHaveLength(1);
    expect(sigv4.Authorization).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(sigv4['X-Amz-Date']).not.toBe('19990101T000000Z');
    expect(sigv4['X-Trace']).toBe('t');

    const wsse = await send(
      { 'x-wsse': 'stale' },
      { type: 'wsse', wsse: { username: 'u', password: 'p' } }
    );
    expect(Object.keys(wsse).filter((k) => k.toLowerCase() === 'x-wsse')).toEqual(['X-WSSE']);
  });

  it('does not add SigV4 headers when auth is omitted', async () => {
    const fetcher = vi.fn(makeFetcher('{}'));
    await executeHttpProxy({ method: 'GET', url: 'https://example.com/', timeout: 1000 }, fetcher, {
      allowLocalhost: false,
    });
    const arg = fetcher.mock.calls[0]?.[0];
    expect(asRecord(arg!.headers).Authorization).toBeUndefined();
  });
});

describe('executeHttpProxyStreaming', () => {
  const streamingFetcher = () => {
    let seen: AbortSignal | undefined;
    const fetcher: Fetcher = vi.fn(async (req) => {
      seen = req.signal;
      return {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'text/event-stream' },
        text: async () => '',
        contentLengthHeader: null,
        body: new ReadableStream<Uint8Array>(),
      };
    });
    return { fetcher, signal: () => seen };
  };

  it('chains a caller signal into the request for the stream lifetime (after success too)', async () => {
    const { fetcher, signal } = streamingFetcher();
    const caller = new AbortController();
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/sse', timeout: 1000 },
      fetcher,
      { allowLocalhost: false, signal: caller.signal }
    );
    expect(r.ok).toBe(true);
    expect(signal()?.aborted).toBe(false);
    caller.abort();
    expect(signal()?.aborted).toBe(true);
  });

  it('reports an already-aborted caller signal as aborted, not a timeout', async () => {
    const caller = new AbortController();
    caller.abort();
    const fetcher: Fetcher = vi.fn(async (req) => {
      if (req.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      throw new Error('unreachable');
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/sse', timeout: 1000 },
      fetcher,
      { allowLocalhost: false, signal: caller.signal }
    );
    expect(r).toEqual({ ok: false, status: 499, payload: { error: 'Request aborted' } });
  });

  it('without a caller signal behaves as before (timeout semantics untouched)', async () => {
    const { fetcher, signal } = streamingFetcher();
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/sse', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    expect(signal()?.aborted).toBe(false);
  });

  it('returns the upstream body without calling text()', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk1'));
        controller.enqueue(new TextEncoder().encode('chunk2'));
        controller.close();
      },
    });
    const fetcher: Fetcher = vi.fn(async () => ({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/event-stream' },
      text: async () => {
        throw new Error('text() must not be called in streaming mode');
      },
      contentLengthHeader: null,
      body: stream,
    }));
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/sse', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const reader = r.response.body.getReader();
      const a = await reader.read();
      expect(new TextDecoder().decode(a.value)).toBe('chunk1');
      const b = await reader.read();
      expect(new TextDecoder().decode(b.value)).toBe('chunk2');
      const c = await reader.read();
      expect(c.done).toBe(true);
    }
  });

  it('returns 502 if the fetcher does not provide body', async () => {
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      text: async () => 'oops',
      contentLengthHeader: null,
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(502);
      expect(r.payload.error).toMatch(/streaming/i);
    }
  });

  it.each([
    ['GET', 204],
    ['GET', 205],
    ['GET', 304],
    ['HEAD', 200],
  ])(
    'treats a null body as an empty stream for %s %i (fetch gives no body)',
    async (method, status) => {
      const fetcher: Fetcher = async () => ({
        status,
        statusText: '',
        headers: { 'content-length': '1234' },
        text: async () => '',
        contentLengthHeader: '1234',
        body: null,
      });
      const r = await executeHttpProxyStreaming(
        { method, url: 'https://example.com/', timeout: 1000 },
        fetcher,
        { allowLocalhost: false }
      );
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.response.status).toBe(status);
        const { done } = await r.response.body.getReader().read();
        expect(done).toBe(true);
      }
    }
  );

  it('forwards sanitized headers in the streaming response', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: {
        'content-type': 'application/x-ndjson',
        'transfer-encoding': 'chunked',
      },
      text: async () => '',
      contentLengthHeader: null,
      body: stream,
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.response.headers['content-type']).toBe('application/x-ndjson');
      expect(r.response.headers['transfer-encoding']).toBeUndefined();
    }
  });

  it('rejects disallowed methods (validation runs before fetcher call)', async () => {
    const fetcher = vi.fn();
    const r = await executeHttpProxyStreaming(
      { method: 'TRACE', url: 'https://example.com/', timeout: 1000 },
      fetcher as Fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects URL pointing to private IP', async () => {
    const fetcher = vi.fn();
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'http://10.0.0.1/', timeout: 1000 },
      fetcher as Fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });

  it('passes sanitized request headers to the fetcher', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetcher = vi.fn<Fetcher>(async () => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      text: async () => '',
      contentLengthHeader: null,
      body: stream,
    }));
    await executeHttpProxyStreaming(
      {
        method: 'GET',
        url: 'https://example.com/',
        headers: { Host: 'attacker.com', 'X-OK': 'yes' },
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    const arg = fetcher.mock.calls[0]?.[0];
    const headers = asRecord(arg!.headers);
    expect(headers.Host).toBeUndefined();
    expect(headers['X-OK']).toBe('yes');
  });

  it('aborts on timeout', async () => {
    const fetcher: Fetcher = (req) =>
      new Promise((_, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 50 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(504);
  });

  it('returns 502 on fetcher error (non-abort)', async () => {
    const fetcher: Fetcher = async () => {
      throw new Error('upstream gone');
    };
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(502);
      expect(r.payload.error).toMatch(/upstream gone/);
    }
  });

  it('does NOT enforce MAX_RESPONSE_SIZE on the streaming path', async () => {
    // Streaming is unbounded by design — the upstream may legitimately send
    // gigabytes of NDJSON. The shared core does not cap; consumers (renderer
    // viewer) impose their own per-chunk or windowed-render budgets.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const huge = String(MAX_RESPONSE_SIZE * 100);
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      text: async () => '',
      contentLengthHeader: huge,
      body: stream,
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
  });

  it('propagates negotiatedAlpn when fetcher provides it', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      text: async () => '',
      contentLengthHeader: null,
      body: stream,
      negotiatedAlpn: 'h2' as const,
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.response.negotiatedAlpn).toBe('h2');
  });
});

describe('executeHttpProxy timings', () => {
  it('measures time to headers and download, and passes connection phases through', async () => {
    const fetcher: Fetcher = vi.fn(async () => ({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/plain' },
      text: async () => {
        await new Promise((r) => setTimeout(r, 15));
        return 'ok';
      },
      contentLengthHeader: '2',
      connectionTimings: { dns: 3.4, connect: 12.6 },
    }));
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.response.timings;
    expect(t?.dns).toBe(3);
    expect(t?.connect).toBe(13);
    expect(Number.isInteger(t?.ttfb)).toBe(true);
    expect(t?.download).toBeGreaterThanOrEqual(10);
  });

  it('omits connection phases the fetcher could not observe', async () => {
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      makeFetcher('{}'),
      { allowLocalhost: false }
    );
    expect(r.ok && Object.keys(r.response.timings ?? {}).sort()).toEqual(['download', 'ttfb']);
  });
});

const CHUNK = 1024 * 1024;

/**
 * A body with no Content-Length that is larger than the cap. Counts the bytes
 * actually pulled so a test can prove the reader stopped at the cap instead of
 * buffering the whole body first.
 */
function oversizeStream(fill: number): {
  stream: ReadableStream<Uint8Array>;
  pulled: () => number;
} {
  let pulled = 0;
  const total = 2 * MAX_RESPONSE_SIZE;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= total) {
        controller.close();
        return;
      }
      pulled += CHUNK;
      controller.enqueue(new Uint8Array(CHUNK).fill(fill));
    },
  });
  return { stream, pulled: () => pulled };
}

function respondWith(overrides: Partial<FetcherResponse>): Fetcher {
  return vi.fn().mockResolvedValue({
    status: 200,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'text/plain' }),
    text: async () => '',
    contentLengthHeader: null,
    ...overrides,
  });
}

const runBig = (fetcher: Fetcher) =>
  executeHttpProxy({ method: 'GET', url: 'https://example.com/big' }, fetcher, {
    allowLocalhost: false,
  });

describe('executeHttpProxy — response cap without Content-Length', () => {
  it('stops reading a text body at the cap and returns 413', async () => {
    const { stream, pulled } = oversizeStream(0x61);
    const text = vi.fn(async () => 'x');
    const result = await runBig(respondWith({ body: stream, text }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
    expect(text).not.toHaveBeenCalled();
    // One chunk of stream read-ahead (highWaterMark) past the one that crossed the cap.
    expect(pulled()).toBeLessThanOrEqual(MAX_RESPONSE_SIZE + 2 * CHUNK);
  });

  it('stops reading a binary body at the cap and returns 413', async () => {
    const { stream, pulled } = oversizeStream(0xff);
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
    const result = await runBig(
      respondWith({
        headers: new Headers({ 'content-type': 'application/octet-stream' }),
        body: stream,
        arrayBuffer,
      })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
    expect(arrayBuffer).not.toHaveBeenCalled();
    // One chunk of stream read-ahead (highWaterMark) past the one that crossed the cap.
    expect(pulled()).toBeLessThanOrEqual(MAX_RESPONSE_SIZE + 2 * CHUNK);
  });

  it('measures the text cap in UTF-8 bytes, not UTF-16 code units', async () => {
    // Each '€' is 1 UTF-16 unit but 3 UTF-8 bytes: under the cap by .length,
    // over it by bytes.
    const body = '€'.repeat(Math.floor(MAX_RESPONSE_SIZE / 3) + 1);
    const result = await runBig(respondWith({ text: async () => body, body: null }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
  });

  it('reads an in-cap streamed text body and reports its byte size', async () => {
    const bytes = new TextEncoder().encode('héllo');
    const result = await runBig(
      respondWith({
        body: new ReadableStream({
          start(c) {
            c.enqueue(bytes);
            c.close();
          },
        }),
        text: async () => 'should-not-be-used',
      })
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.response.body).toBe('héllo');
      expect(result.response.size).toBe(bytes.byteLength);
    }
  });
});

describe('413 on an oversize Content-Length releases the upstream body', () => {
  it('cancels the unread body before answering 413', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/octet-stream' },
      text: async () => '',
      body,
      contentLengthHeader: String(MAX_RESPONSE_SIZE + 1),
    });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(413);
    expect(cancelled).toBe(true);
  });
});

describe('URL userinfo (https://user:pass@host/)', () => {
  function capturing(responses: FetcherResponse[] = []) {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetcher: Fetcher = vi.fn(async (req): Promise<FetcherResponse> => {
      calls.push({ url: req.url, headers: asRecord(req.headers) });
      return (
        responses.shift() ?? {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/plain' },
          text: async () => 'ok',
          contentLengthHeader: '2',
        }
      );
    });
    return { fetcher, calls };
  }
  const authHeader = (h: Record<string, string>) =>
    Object.entries(h).find(([k]) => k.toLowerCase() === 'authorization')?.[1];

  it('strips the credentials from the wire URL and sends them as Basic auth', async () => {
    const { fetcher, calls } = capturing();
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://al%40ice:p%C3%BC%3Ass@example.com/x?q=1', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe('https://example.com/x?q=1');
    expect(authHeader(calls[0]?.headers ?? {})).toBe(
      `Basic ${Buffer.from('al@ice:pü:ss', 'utf8').toString('base64')}`
    );
  });

  it('keeps raw bytes when encodeUrl is false', async () => {
    const { fetcher, calls } = capturing();
    await executeHttpProxy(
      { method: 'GET', url: 'https://u:p@example.com/a b?x=[1]', encodeUrl: false, timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(calls[0]?.url).toBe('https://example.com/a b?x=[1]');
    expect(authHeader(calls[0]?.headers ?? {})).toBe(`Basic ${btoa('u:p')}`);
  });

  it('does not override an explicit Authorization header or auth config', async () => {
    const a = capturing();
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://u:p@example.com/',
        headers: { authorization: 'Bearer t' },
        timeout: 1000,
      },
      a.fetcher,
      { allowLocalhost: false }
    );
    expect(a.calls[0]?.url).toBe('https://example.com/');
    expect(authHeader(a.calls[0]?.headers ?? {})).toBe('Bearer t');

    const b = capturing();
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://u:p@example.com/',
        auth: { type: 'bearer' },
        timeout: 1000,
      },
      b.fetcher,
      { allowLocalhost: false }
    );
    expect(b.calls[0]?.url).toBe('https://example.com/');
    expect(authHeader(b.calls[0]?.headers ?? {})).toBeUndefined();
  });

  it('treats a bare auth type (CLI / VS Code marker for header- or query-applied auth) as configured', async () => {
    for (const type of ['basic', 'bearer', 'api-key', 'oauth2'] as const) {
      const c = capturing();
      const r = await executeHttpProxy(
        {
          method: 'GET',
          url: 'https://u:p@example.com/',
          params: { api_key: 'k' },
          auth: { type },
          timeout: 1000,
        },
        c.fetcher,
        { allowLocalhost: false }
      );
      expect(r.ok).toBe(true);
      expect(c.calls[0]?.url).toBe('https://example.com/?api_key=k');
      expect(authHeader(c.calls[0]?.headers ?? {})).toBeUndefined();
    }
  });

  it('drops the URL-derived Authorization on a cross-origin redirect, even with followAuthHeader', async () => {
    const { fetcher, calls } = capturing([
      {
        status: 302,
        statusText: 'Found',
        headers: { location: 'https://other.example.net/next' },
        text: async () => '',
        contentLengthHeader: '0',
      },
    ]);
    const r = await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://u:p@example.com/',
        redirectPolicy: { followAuthHeader: true },
        timeout: 1000,
      },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(authHeader(calls[0]?.headers ?? {})).toBeDefined();
    expect(authHeader(calls[1]?.headers ?? {})).toBeUndefined();
  });

  it('never echoes the password in a transport error', async () => {
    const fetcher: Fetcher = vi.fn(async (req) => {
      throw new TypeError(`fetch failed for ${req.url}`);
    });
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://u:hunter2@example.com/', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.payload.error).not.toContain('hunter2');
  });

  it('strips the credentials on the streaming path too', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetcher: Fetcher = vi.fn(async (req) => {
      calls.push({ url: req.url, headers: asRecord(req.headers) });
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        text: async () => '',
        contentLengthHeader: null,
        body: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
      };
    });
    const r = await executeHttpProxyStreaming(
      { method: 'GET', url: 'https://u:p@example.com/s', timeout: 1000 },
      fetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(true);
    expect(calls[0]?.url).toBe('https://example.com/s');
    expect(authHeader(calls[0]?.headers ?? {})).toBe(`Basic ${btoa('u:p')}`);
  });
});

describe('default request headers', () => {
  async function sentHeaders(headers?: Record<string, string>) {
    let sent: Record<string, string> = {};
    const fetcher: Fetcher = vi.fn(async (req): Promise<FetcherResponse> => {
      sent = asRecord(req.headers);
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        text: async () => '',
        contentLengthHeader: '0',
      };
    });
    await executeHttpProxy(
      {
        method: 'GET',
        url: 'https://example.com/',
        timeout: 1000,
        ...(headers ? { headers } : {}),
      },
      fetcher,
      { allowLocalhost: false }
    );
    return sent;
  }

  it('sends User-Agent and Accept when the user set none, and no Accept-Encoding', async () => {
    const sent = await sentHeaders();
    expect(sent['User-Agent']).toBe('Restura');
    expect(sent.Accept).toBe('*/*');
    expect(Object.keys(sent).some((k) => k.toLowerCase() === 'accept-encoding')).toBe(false);
  });

  it('keeps the user’s own values in any casing', async () => {
    const sent = await sentHeaders({ 'user-agent': 'mine/1', ACCEPT: 'application/json' });
    expect(sent).toMatchObject({ 'user-agent': 'mine/1', ACCEPT: 'application/json' });
    expect(Object.keys(sent).filter((k) => k.toLowerCase() === 'user-agent')).toHaveLength(1);
    expect(Object.keys(sent).filter((k) => k.toLowerCase() === 'accept')).toHaveLength(1);
  });
});

describe.each([
  ['executeHttpProxy', executeHttpProxy],
  ['executeHttpProxyStreaming', executeHttpProxyStreaming],
])('%s failures', (_name, execute) => {
  const options = { allowLocalhost: false };
  const spec = { method: 'GET', url: 'https://example.com/a' };
  const answer = (status: number, headers: Record<string, string> = {}): Fetcher =>
    vi.fn(async () => ({
      status,
      statusText: '',
      headers,
      text: async () => '{}',
      body: new Response('{}').body,
      contentLengthHeader: null,
    }));

  it('waits without a limit when the timeout is 0', async () => {
    const setTimer = vi.spyOn(globalThis, 'setTimeout');
    const result = await execute({ ...spec, timeout: 0 }, answer(200), options);
    expect(result.ok).toBe(true);
    expect(setTimer).not.toHaveBeenCalled();
    setTimer.mockRestore();
  });

  it('reports its own timeout', async () => {
    const fetcher: Fetcher = (req) =>
      new Promise((_resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(new Error('socket closed')));
      });
    expect(await execute({ ...spec, timeout: 5 }, fetcher, options)).toEqual({
      ok: false,
      status: 504,
      payload: { error: 'Request timeout after 5ms' },
    });
  });

  it.each([
    [{ maxRedirects: 1 }],
    [{ maxRedirects: 1, followOriginalMethod: true, followAuthHeader: true, stripReferer: true }],
  ])('refuses a redirect over the limit of %j', async (redirectPolicy) => {
    const fetcher = answer(302, { location: 'https://example.com/b' });
    const result = await execute({ ...spec, timeout: 1000, redirectPolicy }, fetcher, options);
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when the request cannot be signed', async () => {
    const fetcher = answer(200);
    const result = await execute(
      {
        ...spec,
        timeout: 1000,
        auth: {
          type: 'aws-signature',
          awsSignature: { accessKey: 'a', secretKey: 's', region: 'r', service: 'x' },
        },
      },
      fetcher,
      {
        ...options,
        resolveSecret: () => 's',
        sigV4Signer: async () => {
          throw new Error('no key');
        },
      }
    );
    expect(result).toEqual({
      ok: false,
      status: 500,
      payload: { error: 'Auth signing failed: no key' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('names the limit when fetch() refuses a GET with a body, and only then', async () => {
    const send = (message: string) =>
      execute(
        { ...spec, timeout: 1000, bodyType: 'json', data: '{}' },
        async () => {
          throw new TypeError(message);
        },
        options
      );
    expect(await send('Request with GET/HEAD method cannot have body.')).toMatchObject({
      status: 400,
      payload: { error: expect.stringContaining('cannot send a request body with GET') },
    });
    expect(await send('fetch failed')).toMatchObject({ status: 502 });
  });
});

describe('a runtime that gives the body as an ArrayBuffer only', () => {
  const fetchBytes = (buffer: ArrayBuffer): Fetcher =>
    vi.fn(async () => ({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'image/png' },
      text: async () => '',
      arrayBuffer: async () => buffer,
      contentLengthHeader: null,
    }));
  const get = (buffer: ArrayBuffer) =>
    executeHttpProxy(
      { method: 'GET', url: 'https://example.com/a.png', timeout: 1000 },
      fetchBytes(buffer),
      { allowLocalhost: false }
    );

  it('keeps the bytes, and refuses more than the cap', async () => {
    const small = await get(new Uint8Array([137, 80, 78, 71]).buffer);
    expect(small).toMatchObject({ ok: true, response: { bodyEncoding: 'base64' } });
    // Only the length is read before the refusal.
    const huge = { byteLength: MAX_RESPONSE_SIZE + 1 } as ArrayBuffer;
    expect(await get(huge)).toMatchObject({ ok: false, status: 413 });
  });
});
