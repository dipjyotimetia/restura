import { describe, expect, it, vi } from 'vitest';
import { executeHttpProxy } from './http-proxy';
import {
  MAX_RESPONSE_SIZE,
  megabytes,
  READ_AHEAD,
  ResponseTooLargeError,
  responseTooLargeMessage,
} from './proxy-limits';
import type { BodySink, SinkHead } from './response-body';
import type { Fetcher, FetcherRequest, FetcherResponse } from './types';

const MB = megabytes(1);

function stream(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function answer(overrides: Partial<FetcherResponse> = {}) {
  const seen: FetcherRequest[] = [];
  const fetcher: Fetcher = async (request) => {
    seen.push(request);
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/plain' },
      text: async () => '',
      contentLengthHeader: null,
      body: stream(new Uint8Array(2 * MB)),
      ...overrides,
    };
  };
  return { fetcher, seen };
}

const spec = { method: 'GET', url: 'https://example.com/files/big?token=1' };

describe('responseTooLargeMessage', () => {
  it('names the limit, and the size when it is known', () => {
    expect(responseTooLargeMessage(megabytes(50))).toBe('Response too large (max 50MB)');
    expect(responseTooLargeMessage(megabytes(50), 62.34 * MB)).toBe(
      'Response too large (max 50MB; the server announced 62.3MB)'
    );
  });
});

describe('executeHttpProxy — maxResponseBytes', () => {
  it('reads up to the given limit and lets the fetcher read a little further', async () => {
    const { fetcher, seen } = answer();
    const options = { allowLocalhost: false, maxResponseBytes: 2 * MB };
    const result = await executeHttpProxy(spec, fetcher, options);
    expect(result.ok && result.response.size).toBe(2 * MB);
    expect(seen[0]?.maxResponseBytes).toBe(2 * MB + READ_AHEAD);
  });

  it('refuses above it, while reading and from Content-Length', async () => {
    const options = { allowLocalhost: false, maxResponseBytes: MB };
    expect(await executeHttpProxy(spec, answer().fetcher, options)).toEqual({
      ok: false,
      status: 413,
      payload: { error: 'Response too large (max 1MB)' },
    });
    const announced = answer({ contentLengthHeader: String(3 * MB) });
    expect(await executeHttpProxy(spec, announced.fetcher, options)).toMatchObject({
      payload: { error: 'Response too large (max 1MB; the server announced 3MB)' },
    });
  });

  it('reports a limit the fetcher hit while decompressing as the same refusal', async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.error(new ResponseTooLargeError(MB)),
    });
    const options = { allowLocalhost: false, maxResponseBytes: MB };
    expect(await executeHttpProxy(spec, answer({ body }).fetcher, options)).toEqual({
      ok: false,
      status: 413,
      payload: { error: 'Response too large (max 1MB)' },
    });
  });

  it('keeps the 10 MB default when no limit is given', async () => {
    const { fetcher, seen } = answer();
    await executeHttpProxy(spec, fetcher, { allowLocalhost: false });
    expect(seen[0]?.maxResponseBytes).toBe(MAX_RESPONSE_SIZE + READ_AHEAD);
  });
});

describe('executeHttpProxy — bodySink', () => {
  it('hands over a body of any size and reports what the sink took', async () => {
    const heads: SinkHead[] = [];
    const bodySink: BodySink = async (head, body) => {
      heads.push(head);
      const size = (await new Response(body).arrayBuffer()).byteLength;
      return { size, pausedMs: 0 };
    };
    const { fetcher, seen } = answer({
      contentLengthHeader: String(2 * MB),
      headers: { 'content-type': 'application/zip' },
    });
    const result = await executeHttpProxy(spec, fetcher, {
      allowLocalhost: false,
      maxResponseBytes: MB,
      bodySink,
    });
    expect(result.ok && result.response).toMatchObject({ body: '', size: 2 * MB, status: 200 });
    expect(result.ok && result.response).not.toHaveProperty('bodyEncoding');
    expect(heads).toEqual([
      {
        method: 'GET',
        url: spec.url,
        status: 200,
        headers: { 'content-type': 'application/zip' },
        total: 2 * MB,
      },
    ]);
    expect(seen[0]?.maxResponseBytes).toBe(Number.POSITIVE_INFINITY);
  });

  it('names the URL that answered after a redirect', async () => {
    const urls: string[] = [];
    const moved: Record<string, string> = { location: '/files/report.pdf?sig=x' };
    const fetcher: Fetcher = async (request) => ({
      status: request.url.endsWith('/start') ? 302 : 200,
      statusText: '',
      headers: request.url.endsWith('/start') ? moved : {},
      text: async () => '',
      contentLengthHeader: null,
      body: stream(),
    });
    await executeHttpProxy({ method: 'GET', url: 'https://example.com/start' }, fetcher, {
      allowLocalhost: false,
      bodySink: async (head) => {
        urls.push(head.url);
        return { size: 0, pausedMs: 0 };
      },
    });
    expect(new URL(urls[0] ?? '').pathname).toBe('/files/report.pdf');
  });

  it('buffers under the limit when the sink declines', async () => {
    const options = {
      allowLocalhost: false,
      maxResponseBytes: MB,
      bodySink: async () => undefined,
    };
    const small = answer({ status: 404, body: stream(new TextEncoder().encode('gone')) });
    const shown = await executeHttpProxy(spec, small.fetcher, options);
    expect(shown.ok && shown.response).toMatchObject({ body: 'gone', status: 404 });
    const large = await executeHttpProxy(spec, answer({ status: 500 }).fetcher, options);
    expect(large).toMatchObject({
      ok: true,
      response: { status: 500, bodyNotice: expect.any(String) },
    });
  });

  it('is not asked about a response without a body', async () => {
    const bodySink = vi.fn<BodySink>();
    const options = { allowLocalhost: false, bodySink };
    await executeHttpProxy({ ...spec, method: 'HEAD' }, answer().fetcher, options);
    await executeHttpProxy(spec, answer({ status: 204 }).fetcher, options);
    expect(bodySink).not.toHaveBeenCalled();
  });

  it('lets a long download outlast the request timeout, and leaves out the dialog time', async () => {
    const { fetcher } = answer();
    const result = await executeHttpProxy({ ...spec, timeout: 40 }, fetcher, {
      allowLocalhost: false,
      bodySink: async () => {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return { size: 1, pausedMs: 100 };
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.response.timings?.download).toBeLessThan(90);
  });

  it('reports a sink failure as the request failure', async () => {
    const result = await executeHttpProxy(spec, answer().fetcher, {
      allowLocalhost: false,
      bodySink: async () => {
        throw new Error('Download not saved: the disk is full.');
      },
    });
    expect(result).toMatchObject({
      ok: false,
      payload: { error: expect.stringContaining('the disk is full') },
    });
  });
});
