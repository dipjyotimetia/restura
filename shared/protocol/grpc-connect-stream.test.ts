// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  type ConnectStreamEvent,
  type ConnectStreamSpec,
  executeConnectServerStream,
} from './grpc-connect-stream';
import type { Fetcher, FetcherRequest } from './types';

const enc = new TextEncoder();
const OPTS = { allowLocalhost: false };

function spec(overrides: Partial<ConnectStreamSpec> = {}): ConnectStreamSpec {
  return {
    url: 'https://grpc.example.com',
    service: 'echo.v1.EchoService',
    method: 'ServerStreamEcho',
    message: { text: 'hi' },
    ...overrides,
  };
}

function envelope(json: unknown, flags = 0): Uint8Array {
  const payload = enc.encode(JSON.stringify(json));
  const out = new Uint8Array(5 + payload.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function fetcherReturning(
  body: Uint8Array | string,
  init: { status?: number; headers?: Record<string, string> } = {},
  capture?: (req: FetcherRequest) => void
): Fetcher {
  return async (req) => {
    capture?.(req);
    const bytes = typeof body === 'string' ? enc.encode(body) : body;
    return {
      status: init.status ?? 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/connect+json', ...init.headers }),
      text: async () => new TextDecoder().decode(bytes),
      contentLengthHeader: null,
      // Split mid-envelope so the decoder has to reassemble frames.
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 3));
          controller.enqueue(bytes.subarray(3));
          controller.close();
        },
      }),
    };
  };
}

async function drain(events: AsyncIterable<ConnectStreamEvent>): Promise<ConnectStreamEvent[]> {
  const out: ConnectStreamEvent[] = [];
  for await (const ev of events) out.push(ev);
  return out;
}

describe('executeConnectServerStream (#1099)', () => {
  it('sends one enveloped JSON request and yields each message, then trailers', async () => {
    let sent: FetcherRequest | undefined;
    const body = concat(
      envelope({ text: 'a' }),
      envelope({ text: 'b' }),
      envelope({ metadata: { 'x-trace': ['t1', 't2'] } }, 0x02)
    );
    const result = executeConnectServerStream(
      spec({ metadata: { 'x-tenant': 'acme', 'content-type': 'text/plain' }, timeout: 1500 }),
      fetcherReturning(body, { headers: { 'x-lead': 'l' } }, (r) => {
        sent = r;
      }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const events = await drain(result.events);

    expect(sent?.url).toBe('https://grpc.example.com/echo.v1.EchoService/ServerStreamEcho');
    expect(sent?.headers).toMatchObject({
      'x-tenant': 'acme',
      'Content-Type': 'application/connect+json',
      'Connect-Protocol-Version': '1',
      'Connect-Timeout-Ms': '1500',
    });
    const reqBytes = sent?.body as Uint8Array;
    expect(reqBytes[0]).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(reqBytes.subarray(5)))).toEqual({ text: 'hi' });

    expect(events[0]).toMatchObject({ type: 'headers', headers: { 'x-lead': 'l' } });
    expect(events.filter((e) => e.type === 'message').map((e) => e.data)).toEqual([
      { text: 'a' },
      { text: 'b' },
    ]);
    expect(events.at(-1)).toMatchObject({
      type: 'end',
      grpcStatus: 0,
      grpcStatusText: 'OK',
      trailers: { 'x-trace': 't1, t2' },
    });
  });

  it('maps an end-stream error, with its google.rpc details', async () => {
    // google.rpc.ErrorInfo{ reason: "R" } packed as Any value bytes.
    const errorInfo = Buffer.from([0x0a, 0x01, 0x52]).toString('base64');
    const body = concat(
      envelope({ text: 'a' }),
      envelope(
        {
          error: {
            code: 'resource_exhausted',
            message: 'quota',
            details: [{ type: 'google.rpc.ErrorInfo', value: errorInfo }],
          },
        },
        0x02
      )
    );
    const result = executeConnectServerStream(spec(), fetcherReturning(body), OPTS);
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 8,
      grpcMessage: 'quota',
      statusDetails: [{ type: 'google.rpc.ErrorInfo', value: { reason: 'R' } }],
    });
  });

  it('maps a non-200 Connect error body before the stream started', async () => {
    const result = executeConnectServerStream(
      spec(),
      fetcherReturning(JSON.stringify({ code: 'not_found', message: 'nope' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({ type: 'end', grpcStatus: 5, grpcMessage: 'nope' });
  });

  it('fails INTERNAL when the stream ends without an end-stream envelope', async () => {
    const result = executeConnectServerStream(
      spec(),
      fetcherReturning(envelope({ text: 'a' })),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({ type: 'end', grpcStatus: 13 });
  });

  it('refuses a non-Connect content type', async () => {
    const result = executeConnectServerStream(
      spec(),
      fetcherReturning('<html/>', { headers: { 'content-type': 'text/html' } }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({ type: 'end', grpcStatus: 2 });
  });

  it('caps the response at maxResponseBytes', async () => {
    const big = concat(envelope({ text: 'x'.repeat(200) }), envelope({}, 0x02));
    const result = executeConnectServerStream(spec(), fetcherReturning(big), {
      ...OPTS,
      maxResponseBytes: 64,
    });
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({ type: 'end', grpcStatus: 8 });
  });

  it('rejects an SSRF target before sending anything', () => {
    const result = executeConnectServerStream(
      spec({ url: 'http://127.0.0.1:1' }),
      fetcherReturning(''),
      OPTS
    );
    expect(result.ok).toBe(false);
  });

  it('ends CANCELLED when the caller cancels', async () => {
    const fetcher: Fetcher = (req) =>
      new Promise((_, reject) => {
        req.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        );
      });
    const result = executeConnectServerStream(spec(), fetcher, OPTS);
    if (!result.ok) throw new Error('expected ok');
    const pending = drain(result.events);
    await new Promise((r) => setTimeout(r, 5));
    result.cancel();
    expect((await pending).at(-1)).toMatchObject({ type: 'end', grpcStatus: 1 });
  });
});

/** A 200 Connect response whose body stream is driven by `start` (errors, hangs, raw frames). */
function streamingFetcher(
  start: (controller: ReadableStreamDefaultController<Uint8Array>, req: FetcherRequest) => void,
  headers: Record<string, string> = { 'content-type': 'application/connect+json' }
): Fetcher {
  return async (req) => ({
    status: 200,
    statusText: 'OK',
    headers: new Headers(headers),
    text: async () => '',
    contentLengthHeader: null,
    body: new ReadableStream<Uint8Array>({ start: (c) => start(c, req) }),
  });
}

async function endOf(
  s: ConnectStreamSpec,
  fetcher: Fetcher,
  opts: Parameters<typeof executeConnectServerStream>[2] = OPTS
): Promise<ConnectStreamEvent | undefined> {
  const result = executeConnectServerStream(s, fetcher, opts);
  if (!result.ok) throw new Error(`expected ok, got ${result.payload.error}`);
  return (await drain(result.events)).at(-1);
}

describe('executeConnectServerStream — validation and request shape', () => {
  it.each([
    [{ service: '' }, 'Invalid service name format'],
    [{ service: 'bad service!' }, 'Invalid service name format'],
    [{ method: '' }, 'Invalid method name format'],
    [{ method: 'Bad/Method' }, 'Invalid method name format'],
  ])('refuses %j before sending anything', (overrides, error) => {
    let called = false;
    const result = executeConnectServerStream(
      spec(overrides),
      async () => {
        called = true;
        throw new Error('unreachable');
      },
      OPTS
    );
    expect(result).toEqual({ ok: false, status: 400, payload: { error } });
    expect(called).toBe(false);
  });

  it('timeout 0 means no deadline: no Connect-Timeout-Ms header, and an absent message sends {}', async () => {
    let sent: FetcherRequest | undefined;
    const end = await endOf(
      spec({ timeout: 0, message: undefined }),
      fetcherReturning(envelope({}, 0x02), {}, (r) => {
        sent = r;
      })
    );
    expect(sent?.headers).not.toHaveProperty('Connect-Timeout-Ms');
    const reqBytes = sent?.body as Uint8Array;
    expect(JSON.parse(new TextDecoder().decode(reqBytes.subarray(5)))).toEqual({});
    expect(end).toMatchObject({ type: 'end', grpcStatus: 0 });
  });

  it('client / bidi: sends every message as its own envelope in one body (half-duplex)', async () => {
    let sent: FetcherRequest | undefined;
    await endOf(
      spec({ message: { ignored: true }, messages: [{ n: 1 }, { n: 2 }, {}] }),
      fetcherReturning(envelope({}, 0x02), {}, (r) => {
        sent = r;
      })
    );
    const bytes = sent?.body as Uint8Array;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out: unknown[] = [];
    for (let at = 0; at < bytes.byteLength; ) {
      expect(view.getUint8(at)).toBe(0);
      const len = view.getUint32(at + 1, false);
      out.push(JSON.parse(new TextDecoder().decode(bytes.subarray(at + 5, at + 5 + len))));
      at += 5 + len;
    }
    expect(out).toEqual([{ n: 1 }, { n: 2 }, {}]);
  });

  it('an empty message list sends an empty stream', async () => {
    let sent: FetcherRequest | undefined;
    await endOf(
      spec({ messages: [] }),
      fetcherReturning(envelope({}, 0x02), {}, (r) => {
        sent = r;
      })
    );
    expect((sent?.body as Uint8Array).byteLength).toBe(0);
  });

  it('defaults the deadline to 30s and drops reserved Connect headers from metadata', async () => {
    let sent: FetcherRequest | undefined;
    await endOf(
      spec({ metadata: { 'Connect-Timeout-Ms': '1', 'x-keep': 'k' } }),
      fetcherReturning(envelope({}, 0x02), {}, (r) => {
        sent = r;
      })
    );
    expect(sent?.headers).toMatchObject({ 'Connect-Timeout-Ms': '30000', 'x-keep': 'k' });
  });
});

describe('executeConnectServerStream — end-stream parsing', () => {
  it('flattens single-string trailers and skips values with no strings', async () => {
    const end = await endOf(
      spec(),
      fetcherReturning(
        envelope({ metadata: { 'X-One': 'v', 'x-nums': [1, 2], 'x-mixed': ['a', 3, 'b'] } }, 0x02)
      )
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 0 });
    expect((end as { trailers: Record<string, string> }).trailers).toEqual({
      'x-one': 'v',
      'x-mixed': 'a, b',
    });
  });

  it('treats a non-object end-stream body as OK with no trailers', async () => {
    const end = await endOf(spec(), fetcherReturning(envelope(null, 0x02)));
    expect(end).toEqual({
      type: 'end',
      grpcStatus: 0,
      grpcStatusText: 'OK',
      trailers: {},
      size: 9,
    });
  });

  it('ignores array-shaped end-stream metadata', async () => {
    const end = await endOf(spec(), fetcherReturning(envelope({ metadata: ['x'] }, 0x02)));
    expect(end).toMatchObject({ type: 'end', grpcStatus: 0, trailers: {} });
  });

  it('uses the error code as the message when the end-stream error has none', async () => {
    const end = await endOf(
      spec(),
      fetcherReturning(envelope({ error: { code: 'permission_denied', message: '' } }, 0x02))
    );
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 7,
      grpcStatusText: 'PERMISSION_DENIED',
      grpcMessage: 'permission_denied',
    });
    expect(end).not.toHaveProperty('statusDetails');
  });

  it('maps an unknown Connect code to UNKNOWN, keeping the code as the message', async () => {
    const end = await endOf(
      spec(),
      fetcherReturning(envelope({ error: { code: 'constructor' } }, 0x02))
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 2, grpcMessage: 'constructor' });
  });

  it('maps a non-object end-stream error to UNKNOWN with no message', async () => {
    const end = await endOf(spec(), fetcherReturning(envelope({ error: 'boom' }, 0x02)));
    expect(end).toMatchObject({ type: 'end', grpcStatus: 2, grpcStatusText: 'UNKNOWN' });
    expect(end).not.toHaveProperty('grpcMessage');
  });

  it('fails INTERNAL on a message envelope that is not JSON', async () => {
    const bad = new Uint8Array([0, 0, 0, 0, 3, 0x7b, 0x7b, 0x7b]);
    const end = await endOf(spec(), fetcherReturning(bad));
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 13,
      grpcMessage: 'Connect stream message is not valid JSON',
    });
  });

  it('fails INTERNAL on an end-stream envelope that is not JSON', async () => {
    const bad = concat(envelope({ text: 'a' }), new Uint8Array([2, 0, 0, 0, 1, 0x7b]));
    const result = executeConnectServerStream(spec(), fetcherReturning(bad), OPTS);
    if (!result.ok) throw new Error('expected ok');
    const events = await drain(result.events);
    expect(events.filter((e) => e.type === 'message')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: 'end',
      grpcStatus: 13,
      grpcMessage: 'Connect end-stream message is not valid JSON',
    });
  });

  it('refuses a compressed message (no encoding was offered)', async () => {
    const end = await endOf(spec(), fetcherReturning(envelope({ text: 'a' }, 0x01)));
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 13,
      grpcMessage: 'Server sent a compressed Connect message despite no accepted encoding',
    });
  });
});

describe('executeConnectServerStream — response errors', () => {
  it('refuses a response with no content type, naming it as (none)', async () => {
    const end = await endOf(
      spec(),
      streamingFetcher((c) => c.close(), {})
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 2 });
    expect((end as { grpcMessage: string }).grpcMessage).toContain(
      'unsupported content type (none)'
    );
  });

  it('refuses a declared Content-Length above the cap before reading the body', async () => {
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/connect+json' }),
      text: async () => '',
      contentLengthHeader: '1000',
      body: null,
    });
    const end = await endOf(spec(), fetcher, { ...OPTS, maxResponseBytes: 100 });
    expect(end).toMatchObject({ type: 'end', grpcStatus: 8, size: 0 });
    expect((end as { grpcMessage: string }).grpcMessage).toMatch(/^Response too large/);
  });

  it('refuses a non-200 error body above the cap', async () => {
    const end = await endOf(
      spec(),
      fetcherReturning('x'.repeat(200), { status: 500, headers: { 'content-type': 'text/plain' } }),
      { ...OPTS, maxResponseBytes: 64 }
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 8, size: 0 });
  });

  it('carries google.rpc details of a non-200 Connect error body', async () => {
    const errorInfo = Buffer.from([0x0a, 0x01, 0x52]).toString('base64');
    const end = await endOf(
      spec(),
      fetcherReturning(
        JSON.stringify({
          code: 'failed_precondition',
          message: 'nope',
          details: [{ type: 'google.rpc.ErrorInfo', value: errorInfo }],
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    );
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 9,
      grpcMessage: 'nope',
      statusDetails: [{ type: 'google.rpc.ErrorInfo', value: { reason: 'R' } }],
    });
  });

  it('maps a JSON null error body by its HTTP status', async () => {
    const end = await endOf(
      spec(),
      fetcherReturning('null', { status: 503, headers: { 'content-type': 'application/json' } })
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 14, grpcMessage: 'HTTP 503: null' });
    expect(end).not.toHaveProperty('statusDetails');
  });

  it('ends UNAVAILABLE when the fetcher throws', async () => {
    const end = await endOf(spec(), async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 14,
      grpcMessage: 'Proxy request failed: ECONNREFUSED',
      size: 0,
    });
  });

  it('ends UNAVAILABLE with a generic message when the fetcher throws a non-Error', async () => {
    const end = await endOf(spec(), () => Promise.reject('nope'));
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 14,
      grpcMessage: 'Proxy request failed: Proxy request failed',
    });
  });

  it('ends DEADLINE_EXCEEDED when the deadline passes before the response', async () => {
    const fetcher: Fetcher = (req) =>
      new Promise((_, reject) => {
        req.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const end = await endOf(spec({ timeout: 10 }), fetcher);
    expect(end).toMatchObject({
      type: 'end',
      grpcStatus: 4,
      grpcStatusText: 'DEADLINE_EXCEEDED',
      grpcMessage: 'Request timeout after 10ms',
    });
  });

  it('ends DEADLINE_EXCEEDED when the deadline passes mid-stream, keeping earlier messages', async () => {
    const result = executeConnectServerStream(
      spec({ timeout: 20 }),
      streamingFetcher((c, req) => {
        c.enqueue(envelope({ text: 'a' }));
        req.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
      }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const events = await drain(result.events);
    expect(events.filter((e) => e.type === 'message').map((e) => e.data)).toEqual([{ text: 'a' }]);
    expect(events.at(-1)).toMatchObject({ type: 'end', grpcStatus: 4 });
  });

  it('ends CANCELLED when the caller cancels mid-stream', async () => {
    const result = executeConnectServerStream(
      spec(),
      streamingFetcher((c, req) => {
        c.enqueue(envelope({ text: 'a' }));
        req.signal?.addEventListener('abort', () => c.error(new Error('aborted')));
      }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const seen: ConnectStreamEvent[] = [];
    for await (const ev of result.events) {
      seen.push(ev);
      if (ev.type === 'message') result.cancel();
    }
    expect(seen.at(-1)).toMatchObject({
      type: 'end',
      grpcStatus: 1,
      grpcStatusText: 'CANCELLED',
      grpcMessage: 'Call cancelled',
    });
  });

  it('ends UNAVAILABLE when the body stream breaks mid-stream', async () => {
    const result = executeConnectServerStream(
      spec(),
      streamingFetcher((c) => {
        c.enqueue(envelope({ text: 'a' }));
        c.error(new Error('socket hang up'));
      }),
      OPTS
    );
    if (!result.ok) throw new Error('expected ok');
    const end = (await drain(result.events)).at(-1);
    expect(end).toMatchObject({ type: 'end', grpcStatus: 14, grpcMessage: 'socket hang up' });
  });

  it('stringifies a non-Error body failure', async () => {
    const end = await endOf(
      spec(),
      streamingFetcher((c) => c.error('reset'))
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 14, grpcMessage: 'reset' });
  });

  it('ends INTERNAL when a frame declares more than the cap', async () => {
    // Header only: 5 bytes on the wire, but the frame claims 1000 payload bytes.
    const end = await endOf(
      spec(),
      streamingFetcher((c) => {
        c.enqueue(new Uint8Array([0, 0, 0, 0x03, 0xe8]));
        c.close();
      }),
      { ...OPTS, maxResponseBytes: 100 }
    );
    expect(end).toMatchObject({ type: 'end', grpcStatus: 13 });
    expect((end as { grpcMessage: string }).grpcMessage).toMatch(/exceeds the 100-byte limit/);
  });
});
