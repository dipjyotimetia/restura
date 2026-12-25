import { describe, expect, it, vi } from 'vitest';
import { executeHttpProxy } from './http-proxy';
import { megabytes } from './proxy-limits';
import type { Fetcher, FetcherRequest, FetcherResponse } from './types';

const MB = megabytes(1);
const options = { allowLocalhost: false, maxResponseBytes: MB };
const spec = { method: 'GET', url: 'https://example.com/x' };

function answering(over: Partial<FetcherResponse>): Fetcher {
  return async () => ({
    status: 500,
    statusText: 'Internal Server Error',
    headers: { 'content-type': 'text/plain', 'x-trace': 'abc' },
    text: async () => '',
    contentLengthHeader: null,
    ...over,
  });
}

const streamOf = (text: string, fail?: Error): ReadableStream<Uint8Array> => {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (!sent) controller.enqueue(new TextEncoder().encode(text));
      else if (fail) controller.error(fail);
      else controller.close();
      sent = true;
    },
  });
};

describe('an answer that cannot be shown whole', () => {
  it.each([
    ['while reading', null],
    ['from Content-Length', String(2 * MB)],
  ])(
    'keeps status, headers and the start of an error over the limit (%s)',
    async (_how, length) => {
      const body = streamOf(`why it failed${'x'.repeat(2 * MB)}`);
      const result = await executeHttpProxy(
        spec,
        answering({ body, contentLengthHeader: length }),
        options
      );
      expect(result).toMatchObject({
        ok: true,
        response: {
          status: 500,
          headers: { 'x-trace': 'abc' },
          size: MB,
          bodyNotice: expect.stringMatching(/^Only the first 1 MB/),
        },
      });
      expect(result.ok && result.response.body.startsWith('why it failed')).toBe(true);
    }
  );

  it('says nothing about a limit an error answer stays under', async () => {
    const result = await executeHttpProxy(spec, answering({ body: streamOf('no') }), options);
    expect(result).toMatchObject({ ok: true, response: { body: 'no' } });
    expect(result.ok && result.response.bodyNotice).toBeUndefined();
  });

  it('keeps the start of a binary error, and of one a fetcher gives as text only', async () => {
    const headers = { 'content-type': 'image/png' };
    const cut = await executeHttpProxy(
      spec,
      answering({ headers, body: streamOf('x'.repeat(2 * MB)) }),
      options
    );
    expect(cut).toMatchObject({ ok: true, response: { size: MB, bodyEncoding: 'base64' } });
    const text = vi.fn(async () => 'x'.repeat(2 * MB));
    const dropped = await executeHttpProxy(spec, answering({ text }), options);
    expect(dropped).toMatchObject({
      ok: true,
      response: { status: 500, body: '', bodyNotice: expect.any(String) },
    });
  });

  it('names the status of an answer that broke off', async () => {
    const body = streamOf('half', new Error('other side closed'));
    const result = await executeHttpProxy(spec, answering({ status: 200, body }), options);
    expect(result).toEqual({
      ok: false,
      status: 502,
      payload: {
        error: 'The server answered 200, but its body could not be read: other side closed',
      },
    });
  });
});

describe('a multipart part with its own Content-Type', () => {
  const typed = {
    method: 'POST',
    url: 'https://example.com/parts',
    headers: { 'Content-Type': 'multipart/form-data; boundary=mine' },
    bodyType: 'form-data' as const,
    formData: [
      { name: 'meta', value: '{"a":1}', contentType: 'application/json' },
      { name: 'plain', value: 'x' },
    ],
  };
  const boundaryOf = (request: FetcherRequest | undefined) =>
    /boundary=(\S+)/.exec(new Headers(request?.headers).get('content-type') ?? '')?.[1] ?? '?';
  const textOf = (request: FetcherRequest | undefined) =>
    new TextDecoder().decode(request?.body as Uint8Array);

  it('goes out with that type, in the boundary the header names', async () => {
    const seen: FetcherRequest[] = [];
    await executeHttpProxy(
      typed,
      async (request) => {
        seen.push(request);
        return answering({ status: 200 })(request);
      },
      options
    );
    const text = textOf(seen[0]);
    expect(text).toContain(
      'Content-Disposition: form-data; name="meta"\r\nContent-Type: application/json\r\n\r\n{"a":1}\r\n'
    );
    expect(text).toContain('name="plain"\r\n\r\nx\r\n');
    expect(text.startsWith(`--${boundaryOf(seen[0])}\r\n`)).toBe(true);
  });

  it('is sent again unchanged after a Digest challenge', async () => {
    const seen: FetcherRequest[] = [];
    const fetcher: Fetcher = async (request) => {
      seen.push(request);
      return answering(
        seen.length === 1
          ? { status: 401, headers: { 'www-authenticate': 'Digest realm="r", nonce="n"' } }
          : { status: 200 }
      )(request);
    };
    const digest = { username: 'u', password: 'p' };
    await executeHttpProxy({ ...typed, auth: { type: 'digest', digest } }, fetcher, options);
    expect(seen).toHaveLength(2);
    expect(textOf(seen[1])).toBe(textOf(seen[0]));
    expect(textOf(seen[1]).startsWith(`--${boundaryOf(seen[1])}\r\n`)).toBe(true);
  });
});
