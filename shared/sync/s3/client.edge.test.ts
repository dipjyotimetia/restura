import { describe, expect, it, vi } from 'vitest';
import type { FetcherRequest, FetcherResponse } from '../../protocol/types';
import {
  assertValidBucketName,
  createS3Client,
  createSigningTransport,
  resolveS3ObjectUrl,
  S3Error,
  type S3Location,
  type S3Transport,
  type S3WireRequest,
  s3ErrorFor,
  validateS3Endpoint,
} from './client';

const location: S3Location = {
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'my-bucket',
  addressing: 'path',
};
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRETEXAMPLEKEY' };
const enc = new TextEncoder();

function response(partial: Partial<FetcherResponse>): FetcherResponse {
  return {
    status: 200,
    statusText: '',
    headers: {},
    contentLengthHeader: null,
    text: async () => '',
    ...partial,
  };
}

function streamOf(chunks: Uint8Array[]) {
  const state = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks.shift();
      if (next) controller.enqueue(next);
      else controller.close();
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

async function expectS3Error(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(S3Error);
  await expect(promise).rejects.toMatchObject({ code });
}

describe('addressing validation', () => {
  it.each(['ab', 'UPPER', 'a..b', 'a.-b', 'a-.b', '192.168.1.1', '-leading'])(
    'rejects bucket name %j',
    (bucket) => {
      expect(() => assertValidBucketName(bucket, 'path')).toThrow(S3Error);
    }
  );

  it('rejects a non-string bucket', () => {
    expect(() => assertValidBucketName(42 as unknown as string, 'path')).toThrow(
      'not a valid S3 bucket name'
    );
  });

  it('allows dotted names only with path-style addressing', () => {
    expect(() => assertValidBucketName('my.bucket', 'path')).not.toThrow();
    expect(() => assertValidBucketName('my.bucket', 'virtual')).toThrow('path-style');
  });

  it('rejects an invalid region and an over-long key', () => {
    expect(() => resolveS3ObjectUrl({ ...location, region: 'US EAST' }, 'k')).toThrow(
      'region is not valid'
    );
    expect(() => resolveS3ObjectUrl(location, 'k'.repeat(1025))).toThrow('Object key too long');
  });

  it('builds a bucket-level path URL with a query, and a virtual root URL', () => {
    expect(resolveS3ObjectUrl(location, '', {}, { 'list-type': '2', prefix: 'a b' })).toBe(
      'https://s3.us-east-1.amazonaws.com/my-bucket?list-type=2&prefix=a+b'
    );
    expect(resolveS3ObjectUrl({ ...location, addressing: 'virtual' }, '', {}, {})).toBe(
      'https://my-bucket.s3.us-east-1.amazonaws.com/'
    );
  });

  it("percent-encodes RFC 3986 reserved characters !'()* in keys", () => {
    expect(resolveS3ObjectUrl(location, "a/(b)!'*.yml")).toBe(
      'https://s3.us-east-1.amazonaws.com/my-bucket/a/%28b%29%21%27%2A.yml'
    );
  });

  it('rejects endpoints that are not a bare origin', () => {
    for (const endpoint of [
      'https://user:pw@s3.example.com',
      'https://s3.example.com/?x=1',
      'https://s3.example.com/#h',
      'https://s3.example.com/path',
    ]) {
      expect(() => validateS3Endpoint(endpoint)).toThrow('bare origin');
    }
    expect(validateS3Endpoint('https://s3.example.com:8443').host).toBe('s3.example.com:8443');
  });

  it('reports why the SSRF guard refused an endpoint', () => {
    expect(() => validateS3Endpoint('ftp://s3.example.com')).toThrow('The endpoint is not allowed');
  });

  it('allows plain http to loopback only when local addresses are allowed', () => {
    expect(() =>
      validateS3Endpoint('http://127.0.0.1:9000', { allowLocalhost: true })
    ).not.toThrow();
    expect(() =>
      validateS3Endpoint('http://127.0.0.1:9000', { allowLocalhost: false, allowPrivateIPs: true })
    ).toThrow();
  });

  it('allows plain http to private IPv6 literals and refuses public IPv4 ones', () => {
    expect(() =>
      validateS3Endpoint('http://[fd00::1]:9000', { allowPrivateIPs: true })
    ).not.toThrow();
    expect(() => validateS3Endpoint('http://8.8.8.8', { allowPrivateIPs: true })).toThrow(
      'must use https'
    );
  });
});

describe('createSigningTransport', () => {
  it('passes the session token to the signer and returns retry-after from a header record', async () => {
    const calls: FetcherRequest[] = [];
    const transport = createSigningTransport({
      location,
      credentials: { ...credentials, sessionToken: 'SESSION' },
      fetcher: async (req) => {
        calls.push(req);
        return response({
          status: 503,
          headers: { 'Retry-After': ['7', '9'], ETag: '"x"' },
          arrayBuffer: async () => enc.encode('busy').buffer,
        });
      },
    });
    const res = await transport({ method: 'GET', key: 'k', headers: { 'if-match': undefined } });
    expect(res).toMatchObject({ status: 503, retryAfter: '7', etag: '"x"' });
    expect(new TextDecoder().decode(res.body)).toBe('busy');
    const headers = calls[0]?.headers as Record<string, string>;
    expect(headers['x-amz-security-token'] ?? headers['X-Amz-Security-Token']).toBe('SESSION');
    expect(headers).not.toHaveProperty('if-match');
  });

  it('skips the body for HEAD and omits absent etag / retry-after', async () => {
    const text = vi.fn(async () => 'never read');
    const transport = createSigningTransport({
      location,
      credentials,
      fetcher: async () => response({ status: 200, text }),
    });
    const res = await transport({ method: 'HEAD', key: 'k' });
    expect(res).toEqual({ status: 200, body: new Uint8Array(0) });
    expect(text).not.toHaveBeenCalled();
  });

  it('falls back to text() when the runtime surfaces neither a stream nor arrayBuffer', async () => {
    const transport = createSigningTransport({
      location,
      credentials,
      fetcher: async () => response({ text: async () => 'hello' }),
    });
    expect(new TextDecoder().decode((await transport({ method: 'GET', key: 'k' })).body)).toBe(
      'hello'
    );
  });

  it('reads a streamed body and joins its chunks', async () => {
    const transport = createSigningTransport({
      location,
      credentials,
      fetcher: async () =>
        response({ body: streamOf([enc.encode('ab'), enc.encode('cd')]).stream }),
    });
    expect(new TextDecoder().decode((await transport({ method: 'GET', key: 'k' })).body)).toBe(
      'abcd'
    );
  });

  it('cancels a stream that exceeds the cap', async () => {
    const { stream, state } = streamOf([
      enc.encode('12345'),
      enc.encode('67890'),
      enc.encode('x'),
      enc.encode('y'),
    ]);
    const transport = createSigningTransport({
      location,
      credentials,
      maxResponseBytes: 8,
      fetcher: async () => response({ body: stream }),
    });
    await expectS3Error(transport({ method: 'GET', key: 'k' }), 'too-large');
    expect(state.cancelled).toBe(true);
  });

  it('refuses a declared or buffered body over the cap', async () => {
    const declared = createSigningTransport({
      location,
      credentials,
      maxResponseBytes: 4,
      fetcher: async () => response({ contentLengthHeader: '100' }),
    });
    await expectS3Error(declared({ method: 'GET', key: 'k' }), 'too-large');

    const buffered = createSigningTransport({
      location,
      credentials,
      maxResponseBytes: 4,
      fetcher: async () => response({ text: async () => 'too long' }),
    });
    await expectS3Error(buffered({ method: 'GET', key: 'k' }), 'too-large');
  });

  it('rethrows S3Error from the fetcher and hides any other fetch error', async () => {
    const own = createSigningTransport({
      location,
      credentials,
      fetcher: async () => {
        throw new S3Error('too-large', 'from fetcher');
      },
    });
    await expect(own({ method: 'GET', key: 'k' })).rejects.toThrow('from fetcher');

    const leaky = createSigningTransport({
      location,
      credentials,
      fetcher: async () => {
        throw new Error('connect ECONNREFUSED https://s3.../k?X-Amz-Signature=abc');
      },
    });
    const error = await leaky({ method: 'GET', key: 'k' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'http', message: 'Could not reach the bucket endpoint.' });
    expect((error as Error).message).not.toContain('Signature');
  });

  it('combines a caller abort signal with the timeout', async () => {
    let seen: AbortSignal | undefined;
    const transport = createSigningTransport({
      location,
      credentials,
      fetcher: async (req) => {
        seen = req.signal;
        return response({});
      },
    });
    const controller = new AbortController();
    await transport({ method: 'GET', key: 'k', signal: controller.signal });
    expect(seen?.aborted).toBe(false);
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });
});

describe('s3ErrorFor', () => {
  it('maps statuses to error codes and keeps the S3 error code in the message', () => {
    const body = enc.encode('<Error><Code>NoSuchBucket</Code></Error>');
    expect(s3ErrorFor(404, body)).toMatchObject({
      code: 'not-found',
      status: 404,
      message: 'The bucket or object was not found (404 NoSuchBucket).',
    });
    expect(s3ErrorFor(401, new Uint8Array(0))).toMatchObject({ code: 'access-denied' });
    expect(s3ErrorFor(500, new Uint8Array(0))).toMatchObject({
      code: 'http',
      message: 'The bucket request failed (500).',
    });
    expect(s3ErrorFor(409, new Uint8Array(0), undefined, 'GET')).toMatchObject({ code: 'http' });
  });
});

describe('createS3Client edge cases', () => {
  const fixed = (reply: Partial<{ status: number; etag: string; body: Uint8Array }>) => {
    const calls: S3WireRequest[] = [];
    const transport: S3Transport = async (req) => {
      calls.push(req);
      return { status: 200, body: new Uint8Array(0), ...reply };
    };
    return { calls, transport };
  };

  it('headObject returns the etag, null on 404 and throws otherwise', async () => {
    expect(await createS3Client(fixed({ etag: '"h"' })).headObject('k')).toEqual({ etag: '"h"' });
    expect(await createS3Client(fixed({ status: 404 })).headObject('k')).toBeNull();
    await expectS3Error(createS3Client(fixed({ status: 403 })).headObject('k'), 'access-denied');
  });

  it('getObject throws for non-2xx and for bodies over the object cap', async () => {
    await expectS3Error(createS3Client(fixed({ status: 500 })).getObject('k'), 'http');
    const big = fixed({ body: new Uint8Array(10) });
    await expectS3Error(createS3Client({ ...big, maxObjectBytes: 5 }).getObject('k'), 'too-large');
  });

  it('putObject refuses oversized bodies before sending and forwards the signal', async () => {
    const tooBig = fixed({});
    await expectS3Error(
      createS3Client({ ...tooBig, maxObjectBytes: 2 }).putObject('k', new Uint8Array(3)),
      'too-large'
    );
    expect(tooBig.calls).toHaveLength(0);

    const sent = fixed({ etag: '"p"' });
    const signal = new AbortController().signal;
    expect(
      await createS3Client(sent).putObject('k', enc.encode('x'), {
        contentType: 'text/yaml',
        signal,
      })
    ).toEqual({ etag: '"p"' });
    expect(sent.calls[0]).toMatchObject({ headers: { 'content-type': 'text/yaml' }, signal });
  });

  it('deleteObject treats 404 as done and throws on other failures', async () => {
    await expect(createS3Client(fixed({ status: 404 })).deleteObject('k')).resolves.toBeUndefined();
    await expect(createS3Client(fixed({ status: 204 })).deleteObject('k')).resolves.toBeUndefined();
    await expectS3Error(createS3Client(fixed({ status: 500 })).deleteObject('k'), 'http');
  });

  it('listObjectsV2 sends max-keys and the signal, and throws on failure', async () => {
    const listing = fixed({
      body: enc.encode('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
    });
    const signal = new AbortController().signal;
    await createS3Client(listing).listObjectsV2({ prefix: 'p/', maxKeys: 5, signal });
    expect(listing.calls[0]).toMatchObject({
      query: { 'list-type': '2', prefix: 'p/', 'max-keys': '5' },
      signal,
    });
    await expectS3Error(
      createS3Client(fixed({ status: 403 })).listObjectsV2({ prefix: '' }),
      'access-denied'
    );
  });

  it('listAll gives up on a listing that never ends', async () => {
    const endless = fixed({
      body: enc.encode(
        '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t</NextContinuationToken></ListBucketResult>'
      ),
    });
    const signal = new AbortController().signal;
    await expectS3Error(createS3Client(endless).listAll('p/', signal), 'bad-response');
    expect(endless.calls).toHaveLength(100);
    expect(endless.calls[1]).toMatchObject({ query: { 'continuation-token': 't' }, signal });
  });

  it('get/head/delete forward the caller signal', async () => {
    const t = fixed({});
    const client = createS3Client(t);
    const signal = new AbortController().signal;
    await client.getObject('a', signal);
    await client.headObject('b', signal);
    await client.deleteObject('c', signal);
    expect(t.calls.map((c) => c.signal)).toEqual([signal, signal, signal]);
  });
});

describe('throttle retry timing', () => {
  const throttledOnce = (retryAfter?: string) => {
    const statuses = [429];
    const transport: S3Transport = async () => {
      const status = statuses.shift() ?? 200;
      return { status, body: new Uint8Array(0), ...(retryAfter ? { retryAfter } : {}) };
    };
    return transport;
  };

  it('uses exponential backoff without a hint, and an HTTP date hint when given', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    await createS3Client({ transport: throttledOnce(), sleep, random: () => 0 }).getObject('k');
    expect(sleeps).toEqual([500]);

    sleeps.length = 0;
    const future = new Date(Date.now() + 60_000).toUTCString();
    await createS3Client({ transport: throttledOnce(future), sleep, random: () => 0 }).getObject(
      'k'
    );
    // Capped at 20 s however far away the date is.
    expect(sleeps).toEqual([20_000]);
  });

  it('ignores a negative or nonsense hint and adds jitter', async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    await createS3Client({ transport: throttledOnce('-5'), sleep, random: () => 0.5 }).getObject(
      'k'
    );
    await createS3Client({ transport: throttledOnce('soon'), sleep, random: () => 0 }).getObject(
      'k'
    );
    expect(sleeps).toEqual([750, 500]);
  });

  it('an already-aborted request returns the throttled reply instead of sleeping', async () => {
    const controller = new AbortController();
    const statuses = [429];
    const transport: S3Transport = async () => {
      // Abort after the first reply so the client reaches the sleep.
      const status = statuses.shift() ?? 200;
      return { status, retryAfter: '0', body: new Uint8Array(0) };
    };
    const client = createS3Client({ transport });
    controller.abort(new Error('stop'));
    // An aborted request is returned as-is rather than slept on.
    const res = await client.getObject('k', controller.signal).catch((e: unknown) => e);
    expect(res).toMatchObject({ code: 'http' });
  });

  it('the default sleep waits and then retries', async () => {
    vi.useFakeTimers();
    try {
      const statuses = [503];
      const transport: S3Transport = async () => ({
        status: statuses.shift() ?? 200,
        retryAfter: '0',
        body: new Uint8Array(0),
        etag: '"done"',
      });
      const pending = createS3Client({ transport, random: () => 0 }).getObject(
        'k',
        new AbortController().signal
      );
      await vi.advanceTimersByTimeAsync(10);
      expect(await pending).toMatchObject({ etag: '"done"' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('the default sleep rejects when the signal aborts mid-wait', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const transport: S3Transport = async () => ({
        status: 503,
        retryAfter: '10',
        body: new Uint8Array(0),
      });
      const pending = createS3Client({ transport, random: () => 0 })
        .getObject('k', controller.signal)
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1);
      controller.abort(new Error('user cancelled'));
      expect(await pending).toMatchObject({ message: 'user cancelled' });
    } finally {
      vi.useRealTimers();
    }
  });
});
