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
