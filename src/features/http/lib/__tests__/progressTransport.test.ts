import {
  buildCookieHopsSideChannel,
  COOKIE_HOPS_SIDE_CHANNEL_HEADER,
  encodeSetCookieSideChannel,
  SET_COOKIE_SIDE_CHANNEL_HEADER,
} from '@shared/protocol/set-cookie';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const isElectronMock = vi.hoisted(() => vi.fn(() => false));
const bufferedMock = vi.hoisted(() => vi.fn());
const streamingMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/platform', () => ({ isElectron: isElectronMock }));
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedRequest: bufferedMock,
  executeProxiedStreamingRequest: streamingMock,
  ProxyTransportError: class ProxyTransportError extends Error {
    readonly status: number | undefined;
    constructor(message: string, status?: number) {
      super(message);
      this.name = 'ProxyTransportError';
      this.status = status;
    }
  },
}));

import { executeProxiedRequestWithProgress } from '../progressTransport';

const SPEC = { method: 'POST', url: 'https://api.example.test/graphql' } as never;
const enc = (s: string) => new TextEncoder().encode(s);

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc(c));
      controller.close();
    },
  });
}

function upstream(chunks: string[], headers: Record<string, string>, status = 200): Response {
  return new Response(streamOf(chunks), {
    status,
    statusText: 'OK',
    headers: { ...headers, 'x-restura-proxy-stream': '1' },
  });
}

describe('executeProxiedRequestWithProgress — web', () => {
  beforeEach(() => {
    isElectronMock.mockReturnValue(false);
    streamingMock.mockReset();
    bufferedMock.mockReset();
  });

  it('streams via the Worker pass-through, reports each chunk and resolves the buffered shape', async () => {
    streamingMock.mockResolvedValue(
      upstream(['{"a":', '1}'], {
        'content-type': 'application/json',
        [SET_COOKIE_SIDE_CHANNEL_HEADER]: encodeSetCookieSideChannel(['s=1; Path=/']),
      })
    );
    const seen: string[] = [];
    const out = await executeProxiedRequestWithProgress(SPEC, (p) => {
      seen.push(new TextDecoder().decode(p.chunk));
      expect(p.status).toBe(200);
      expect(p.headers['content-type']).toBe('application/json');
    });

    expect(streamingMock.mock.calls[0]![0]).toMatchObject({ streamingMode: true });
    expect(seen).toEqual(['{"a":', '1}']);
    expect(out).toMatchObject({
      status: 200,
      data: '{"a":1}',
      size: 7,
      setCookies: ['s=1; Path=/'],
    });
    expect(out.headers).not.toHaveProperty('x-restura-proxy-stream');
    expect(out.headers).not.toHaveProperty(SET_COOKIE_SIDE_CHANNEL_HEADER);
    expect(out.bodyEncoding).toBeUndefined();
  });

  it('decodes finalUrl and cookieHops from the cookie-hops side channel and strips it', async () => {
    const hops = {
      finalUrl: 'https://auth.example.test/landing',
      cookieHops: [{ url: 'https://api.example.test/graphql', setCookies: ['hop=1'] }],
    };
    streamingMock.mockResolvedValue(
      upstream(['ok'], {
        'content-type': 'text/plain',
        [COOKIE_HOPS_SIDE_CHANNEL_HEADER]: buildCookieHopsSideChannel(hops).value as string,
      })
    );
    const out = await executeProxiedRequestWithProgress(SPEC, () => {});
    expect(out).toMatchObject(hops);
    expect(out.headers).not.toHaveProperty(COOKIE_HOPS_SIDE_CHANNEL_HEADER);
  });

  it('base64-encodes binary content types, like the buffered Worker reply', async () => {
    streamingMock.mockResolvedValue(
      upstream(['--b\r\n\r\n{}\r\n--b--'], { 'content-type': 'multipart/mixed; boundary=b' })
    );
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out.bodyEncoding).toBe('base64');
    expect(atob(out.data as string)).toBe('--b\r\n\r\n{}\r\n--b--');
  });

  it('decodes a text body with its declared charset', async () => {
    streamingMock.mockResolvedValue(
      new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=iso-8859-1',
          'x-restura-proxy-stream': '1',
        },
      })
    );
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out.data).toBe('café');
  });

  const proxyHeader = { 'x-restura-proxy': '1' };

  it('turns a current proxy’s own (unmarked) reply into a ProxyTransportError', async () => {
    streamingMock.mockResolvedValue(
      new Response(JSON.stringify({ error: 'Blocked private address' }), {
        status: 400,
        headers: proxyHeader,
      })
    );
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      name: 'ProxyTransportError',
      message: 'Blocked private address',
      status: 400,
    });

    // Non-JSON, oversized or bodiless proxy errors fall back to a generic message.
    for (const body of ['nope', 'x'.repeat(70 * 1024), null]) {
      streamingMock.mockResolvedValueOnce(
        new Response(body, { status: 401, headers: proxyHeader })
      );
      await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
        message: 'Proxy request failed (401)',
      });
    }
  });

  it('never judges by body: an upstream `{ error }` from an older Worker stays the upstream reply', async () => {
    // No capability header ⇒ older Worker (version skew) ⇒ ambiguous ⇒ upstream.
    streamingMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer' },
      })
    );
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out).toMatchObject({ status: 401, data: '{"error":"unauthorized"}' });
    expect(out.headers['www-authenticate']).toBe('Bearer');

    streamingMock.mockResolvedValueOnce(
      new Response('{"data":{"a":1}}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const progress = vi.fn();
    const ok = await executeProxiedRequestWithProgress(SPEC, progress);
    expect(ok).toMatchObject({ status: 200, data: '{"data":{"a":1}}' });
    expect(progress).toHaveBeenCalled();
  });

  it('strips the capability header from a marked upstream reply', async () => {
    streamingMock.mockResolvedValueOnce(
      new Response('x', {
        status: 200,
        headers: { ...proxyHeader, 'x-restura-proxy-stream': '1', 'content-type': 'text/plain' },
      })
    );
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out.headers).not.toHaveProperty('x-restura-proxy');
  });

  it('wraps network failures but lets aborts through untouched', async () => {
    streamingMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      name: 'ProxyTransportError',
      message: 'Failed to fetch',
    });
    streamingMock.mockRejectedValueOnce('boom');
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      message: 'Proxy request failed',
    });
    const abort = new DOMException('aborted', 'AbortError');
    streamingMock.mockRejectedValueOnce(abort);
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toBe(abort);
  });

  it('caps the streamed body at the proxy response limit', async () => {
    const big = 'x'.repeat(6 * 1024 * 1024);
    streamingMock.mockResolvedValue(upstream([big, big], { 'content-type': 'text/plain' }));
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      status: 413,
    });
  });

  it('keeps the start of an error answer over the limit', async () => {
    const big = 'x'.repeat(6 * 1024 * 1024);
    streamingMock.mockResolvedValue(upstream([big, big], { 'content-type': 'text/plain' }, 500));
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out).toMatchObject({ status: 500, size: 10 * 1024 * 1024 });
    expect(out.bodyNotice).toMatch(/^Only the first 10 MB/);
  });

  it('reads up to the limit the server states (self-host MAX_RESPONSE_MB)', async () => {
    const big = 'x'.repeat(6 * 1024 * 1024);
    const stated = (bytes: string) =>
      upstream([big, big], {
        'content-type': 'text/plain',
        'x-restura-max-response-bytes': bytes,
      });
    streamingMock.mockResolvedValueOnce(stated(String(12 * 1024 * 1024)));
    const out = await executeProxiedRequestWithProgress(SPEC, () => undefined);
    expect(out.size).toBe(12 * 1024 * 1024);
    expect(out.headers).not.toHaveProperty('x-restura-max-response-bytes');

    streamingMock.mockResolvedValueOnce(stated(String(11 * 1024 * 1024)));
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      status: 413,
      message: 'Response too large (max 11MB)',
    });
    streamingMock.mockResolvedValueOnce(stated('garbled'));
    await expect(executeProxiedRequestWithProgress(SPEC, () => undefined)).rejects.toMatchObject({
      message: 'Response too large (max 10MB)',
    });
  });

  it('cancels the upstream body when the read loop throws', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc('a'));
      },
      cancel,
    });
    streamingMock.mockResolvedValue(
      new Response(body, { status: 200, headers: { 'x-restura-proxy-stream': '1' } })
    );
    await expect(
      executeProxiedRequestWithProgress(SPEC, () => {
        throw new Error('sink failed');
      })
    ).rejects.toThrow('sink failed');
    expect(cancel).toHaveBeenCalled();
  });

  it('handles a reply with no body', async () => {
    streamingMock.mockResolvedValue(
      new Response(null, { status: 204, headers: { 'x-restura-proxy-stream': '1' } })
    );
    const progress = vi.fn();
    const out = await executeProxiedRequestWithProgress(SPEC, progress);
    expect(out).toMatchObject({ status: 204, data: '', size: 0 });
    expect(progress).not.toHaveBeenCalled();
  });
});

describe('executeProxiedRequestWithProgress — desktop fallback', () => {
  beforeEach(() => {
    isElectronMock.mockReturnValue(true);
    bufferedMock.mockReset();
  });

  it('uses the buffered IPC call and reports the decoded body once', async () => {
    bufferedMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': ['multipart/mixed; boundary=b'] },
      data: btoa('hello'),
      bodyEncoding: 'base64',
    });
    const progress = vi.fn();
    const signal = new AbortController().signal;
    const desktop = { verifySsl: false } as never;
    const out = await executeProxiedRequestWithProgress(SPEC, progress, { signal }, desktop);
    expect(bufferedMock).toHaveBeenCalledWith(SPEC, { signal }, desktop);
    expect(out.data).toBe(btoa('hello'));
    expect(progress).toHaveBeenCalledOnce();
    const p = progress.mock.calls[0]![0];
    expect(new TextDecoder().decode(p.chunk)).toBe('hello');
    expect(p.headers['content-type']).toBe('multipart/mixed; boundary=b');
  });

  it('reports a text body (and tolerates a non-string body)', async () => {
    bufferedMock.mockResolvedValueOnce({ status: 200, statusText: 'OK', headers: {}, data: 'hi' });
    const progress = vi.fn();
    await executeProxiedRequestWithProgress(SPEC, progress);
    expect(new TextDecoder().decode(progress.mock.calls[0]![0].chunk)).toBe('hi');

    bufferedMock.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { a: 1 },
    });
    await executeProxiedRequestWithProgress(SPEC, progress);
    expect(progress.mock.calls[1]![0].chunk.byteLength).toBe(0);
  });
});
