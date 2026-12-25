import { describe, expect, it } from 'vitest';
import type { FetcherRequest, FetcherResponse } from '../../protocol/types';
import { SyncConflictError } from '../types';
import {
  createS3Client,
  createSigningTransport,
  parseListObjectsV2,
  resolveS3ObjectUrl,
  S3ConcurrentWriteError,
  S3Error,
  type S3Location,
  type S3Transport,
  type S3WireRequest,
  s3ErrorFor,
} from './client';
import { createWorkerS3Transport } from './wire';

const location: S3Location = {
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'my-bucket',
  addressing: 'virtual',
};
const credentials = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'SECRETEXAMPLEKEY' };

function fakeFetcher(
  reply: (req: FetcherRequest) => {
    status: number;
    headers?: Record<string, string>;
    body?: string;
  }
) {
  const calls: FetcherRequest[] = [];
  const fetcher = async (req: FetcherRequest): Promise<FetcherResponse> => {
    calls.push(req);
    const r = reply(req);
    const bytes = new TextEncoder().encode(r.body ?? '');
    return {
      status: r.status,
      statusText: '',
      headers: new Headers(r.headers ?? {}),
      contentLengthHeader: String(bytes.length),
      text: async () => r.body ?? '',
      arrayBuffer: async () => bytes.slice().buffer,
    };
  };
  return { fetcher, calls };
}

describe('resolveS3ObjectUrl', () => {
  it('builds virtual-hosted and path-style URLs with single-encoded keys', () => {
    expect(resolveS3ObjectUrl(location, 'p/collections/c 1/manifest.json')).toBe(
      'https://my-bucket.s3.us-east-1.amazonaws.com/p/collections/c%201/manifest.json'
    );
    expect(
      resolveS3ObjectUrl(
        { ...location, endpoint: 'https://acc.r2.cloudflarestorage.com', addressing: 'path' },
        'a/b'
      )
    ).toBe('https://acc.r2.cloudflarestorage.com/my-bucket/a/b');
  });

  it('rejects bad bucket names before building a hostname', () => {
    for (const bucket of ['evil.com/x', 'a', 'UPPER', 'x..y', '192.168.0.1', 'a@b']) {
      expect(() => resolveS3ObjectUrl({ ...location, bucket }, 'k')).toThrow(S3Error);
    }
    // Dots break TLS wildcard certs in virtual-hosted style.
    expect(() => resolveS3ObjectUrl({ ...location, bucket: 'my.bucket' }, 'k')).toThrow(
      /path-style/
    );
  });

  it('runs the endpoint through the SSRF guard', () => {
    for (const endpoint of [
      'http://169.254.169.254',
      'http://10.0.0.5:9000',
      'ftp://s3.example.com',
      'https://user:pw@s3.example.com',
      'https://s3.example.com/path?x=1',
    ]) {
      expect(() => resolveS3ObjectUrl({ ...location, endpoint, addressing: 'path' }, 'k')).toThrow(
        S3Error
      );
    }
    expect(
      resolveS3ObjectUrl(
        { ...location, endpoint: 'http://10.0.0.5:9000', addressing: 'path' },
        'k',
        { allowPrivateIPs: true }
      )
    ).toBe('http://10.0.0.5:9000/my-bucket/k');
  });
});

describe('S3 client over the signing transport', () => {
  it('signs requests, sends conditional headers and returns the ETag', async () => {
    const { fetcher, calls } = fakeFetcher(() => ({ status: 200, headers: { etag: '"abc"' } }));
    const client = createS3Client({
      transport: createSigningTransport({ location, credentials, fetcher }),
    });
    const res = await client.putObject('k.json', new TextEncoder().encode('{}'), {
      ifNoneMatch: '*',
      contentType: 'application/json',
    });
    expect(res.etag).toBe('"abc"');
    const headers = calls[0]?.headers as Record<string, string>;
    expect(calls[0]?.method).toBe('PUT');
    expect(headers['if-none-match']).toBe('*');
    expect(headers.Authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/
    );
  });

  it('maps 412 to SyncConflictError and 404 GET to null', async () => {
    const { fetcher } = fakeFetcher((req) =>
      req.method === 'GET' ? { status: 404 } : { status: 412 }
    );
    const client = createS3Client({
      transport: createSigningTransport({ location, credentials, fetcher }),
    });
    expect(await client.getObject('missing')).toBeNull();
    await expect(
      client.putObject('m', new Uint8Array([1]), { ifMatch: '"old"' })
    ).rejects.toBeInstanceOf(SyncConflictError);
  });

  it('maps 403 without leaking credentials or the signed URL', async () => {
    const { fetcher } = fakeFetcher(() => ({
      status: 403,
      body: '<Error><Code>SignatureDoesNotMatch</Code><Message>SECRETEXAMPLEKEY</Message></Error>',
    }));
    const client = createS3Client({
      transport: createSigningTransport({ location, credentials, fetcher }),
    });
    const err = await client.getObject('k').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(S3Error);
    expect((err as S3Error).code).toBe('access-denied');
    expect((err as S3Error).message).toMatchInlineSnapshot(
      `"The bucket refused access (403 SignatureDoesNotMatch). Check the credentials and bucket policy."`
    );
    expect(String((err as S3Error).message)).not.toMatch(/SECRET|my-bucket|amazonaws/);
  });

  it.each([
    [403, 'RequestTimeTooSkewed', /the clock is wrong .* Set the date and time/],
    [400, 'ExpiredToken', /credentials for this bucket have expired .* Enter new ones/],
    [400, 'Weird', /The bucket request failed \(400 Weird\)/],
  ])('says what to do about %s %s', (status, code, message) => {
    const body = new TextEncoder().encode(`<Error><Code>${code}</Code></Error>`);
    expect(s3ErrorFor(status, body).message).toMatch(message);
  });

  it('refuses objects over the size cap', async () => {
    const { fetcher } = fakeFetcher(() => ({ status: 200, body: 'x'.repeat(64) }));
    const client = createS3Client({
      transport: createSigningTransport({ location, credentials, fetcher }),
      maxObjectBytes: 16,
    });
    await expect(client.getObject('big')).rejects.toThrow(/too large/);
  });

  it('lists with ListObjectsV2 and follows continuation tokens', async () => {
    const pages = [
      '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>t&amp;2</NextContinuationToken><Contents><Key>p/a</Key><Size>3</Size><ETag>&quot;e1&quot;</ETag></Contents></ListBucketResult>',
      '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>p/b</Key><Size>4</Size></Contents></ListBucketResult>',
    ];
    const { fetcher, calls } = fakeFetcher(() => ({ status: 200, body: pages.shift() ?? '' }));
    const client = createS3Client({
      transport: createSigningTransport({ location, credentials, fetcher }),
    });
    const keys = await client.listAll('p/');
    expect(keys.map((k) => k.key)).toEqual(['p/a', 'p/b']);
    expect(new URL(calls[1]?.url ?? '').searchParams.get('continuation-token')).toBe('t&2');
    expect(new URL(calls[0]?.url ?? '').searchParams.get('list-type')).toBe('2');
  });
});

describe('parseListObjectsV2', () => {
  it('decodes entities and ignores unrelated elements', () => {
    expect(
      parseListObjectsV2(
        '<?xml version="1.0"?><ListBucketResult><Name>b</Name><Contents><Key>a&lt;b&gt;</Key><Size>1</Size></Contents></ListBucketResult>'
      )
    ).toMatchInlineSnapshot(`
      {
        "isTruncated": false,
        "keys": [
          {
            "etag": undefined,
            "key": "a<b>",
            "size": 1,
          },
        ],
        "nextContinuationToken": undefined,
      }
    `);
  });

  it('rejects dot segments and plain http on hosted (nits)', () => {
    expect(() => resolveS3ObjectUrl(location, 'p/../manifest.json')).toThrow(/segments/);
    expect(() => resolveS3ObjectUrl(location, './x')).toThrow(/segments/);
    expect(() =>
      resolveS3ObjectUrl(
        { ...location, endpoint: 'http://s3.example.com', addressing: 'path' },
        'k'
      )
    ).toThrow(/https/);
    expect(
      resolveS3ObjectUrl(
        { ...location, endpoint: 'http://minio.lan:9000', addressing: 'path' },
        'k',
        {
          allowPrivateIPs: true,
        }
      )
    ).toBe('http://minio.lan:9000/my-bucket/k');
    // allowLocalhost / allowPrivateIPs open plain http only for hosts that are
    // actually local or private, not for every public host.
    for (const endpoint of ['http://s3.example.com', 'http://8.8.8.8:9000']) {
      expect(() =>
        resolveS3ObjectUrl({ ...location, endpoint, addressing: 'path' }, 'k', {
          allowLocalhost: true,
          allowPrivateIPs: true,
        })
      ).toThrow(/https/);
    }
    expect(
      resolveS3ObjectUrl(
        { ...location, endpoint: 'http://localhost:9000', addressing: 'path' },
        'k',
        { allowLocalhost: true }
      )
    ).toBe('http://localhost:9000/my-bucket/k');
    expect(() =>
      resolveS3ObjectUrl(
        { ...location, endpoint: 'http://10.0.0.5:9000', addressing: 'path' },
        'k',
        { allowLocalhost: true }
      )
    ).toThrow();
  });
});

describe('throttling (M3)', () => {
  const throttled = (statuses: number[]) => {
    const calls: S3WireRequest[] = [];
    const transport: S3Transport = async (req) => {
      calls.push(req);
      const status = statuses.shift() ?? 200;
      return status === 200
        ? { status, etag: '"e"', body: new TextEncoder().encode('ok') }
        : { status, retryAfter: '1', body: new Uint8Array(0) };
    };
    return { calls, transport };
  };

  it('retries idempotent requests on 429/503 honouring Retry-After, then gives up', async () => {
    const sleeps: number[] = [];
    const { calls, transport } = throttled([503, 429]);
    const client = createS3Client({
      transport,
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0,
    });
    expect((await client.getObject('k'))?.etag).toBe('"e"');
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);

    const conditional = throttled([503]);
    const c2 = createS3Client({ transport: conditional.transport, sleep: async () => {} });
    await c2.putObject('m', new Uint8Array(1), { ifMatch: '"x"' });
    expect(conditional.calls).toHaveLength(2);

    const never = throttled([503, 503, 503, 503, 503]);
    const c3 = createS3Client({ transport: never.transport, sleep: async () => {} });
    await expect(c3.headObject('k')).rejects.toThrow();
    expect(never.calls).toHaveLength(4);
  });

  it('does not retry a plain PUT that is neither conditional nor content-addressed', async () => {
    const { calls, transport } = throttled([503]);
    const client = createS3Client({ transport, sleep: async () => {} });
    await expect(client.putObject('p/restura-sync.json', new Uint8Array(1))).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('unwraps a throttled status carried inside the Worker wire reply', async () => {
    let first = true;
    const transport = createWorkerS3Transport({
      location: {
        endpoint: 'https://s3.test',
        region: 'us-east-1',
        bucket: 'b',
        addressing: 'path',
      },
      credentials: { accessKeyId: 'a', secretAccessKey: 's' },
      post: async () => {
        if (first) {
          first = false;
          return { status: 429, retryAfter: '2' };
        }
        return { status: 200, etag: '"w"' };
      },
    });
    const sleeps: number[] = [];
    const client = createS3Client({
      transport,
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0,
    });
    expect(await client.headObject('k')).toEqual({ etag: '"w"' });
    expect(sleeps).toEqual([2000]);
  });
});

describe('round 4 client nits', () => {
  const statusTransport =
    (status: number, calls: S3WireRequest[]): S3Transport =>
    async (req) => {
      calls.push(req);
      return { status, retryAfter: '10', body: new Uint8Array(0) };
    };

  it('names the workaround when a single-label name is refused over plain http', () => {
    expect(() =>
      resolveS3ObjectUrl({ ...location, endpoint: 'http://minio:9000', addressing: 'path' }, 'k', {
        allowPrivateIPs: true,
      })
    ).toThrow(
      'Plain http needs a LAN address: "minio" is a single-label name. Use its LAN IP, a .internal or .lan alias (e.g. minio.internal), or https.'
    );
  });

  it('allows plain http only for private literals and LAN suffixes, not single-label names', () => {
    for (const endpoint of ['http://ai', 'http://com', 'http://minio']) {
      expect(() =>
        resolveS3ObjectUrl({ ...location, endpoint, addressing: 'path' }, 'k', {
          allowPrivateIPs: true,
        })
      ).toThrow(/https/);
    }
  });

  it('stops backing off when aborted, and retries DELETE', async () => {
    const calls: S3WireRequest[] = [];
    const client = createS3Client({ transport: statusTransport(503, calls) });
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 20);
    await expect(client.getObject('k', controller.signal)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);

    const deletes: S3WireRequest[] = [];
    const c2 = createS3Client({ transport: statusTransport(503, deletes), sleep: async () => {} });
    await expect(c2.deleteObject('k')).rejects.toThrow();
    expect(deletes).toHaveLength(4);
  });

  it('treats only collection blob keys as content-addressed', async () => {
    const stray: S3WireRequest[] = [];
    const c1 = createS3Client({ transport: statusTransport(503, stray), sleep: async () => {} });
    await expect(c1.putObject('p/other/blobs/x', new Uint8Array(1))).rejects.toThrow();
    expect(stray).toHaveLength(1);
    const blob: S3WireRequest[] = [];
    const c2 = createS3Client({ transport: statusTransport(503, blob), sleep: async () => {} });
    await expect(
      c2.putObject(`p/collections/c1/blobs/${'a'.repeat(64)}`, new Uint8Array(1))
    ).rejects.toThrow();
    expect(blob).toHaveLength(4);
  });

  it('maps 409 to a concurrent write only for PUT', async () => {
    const calls: S3WireRequest[] = [];
    const client = createS3Client({ transport: statusTransport(409, calls) });
    const err = await client.getObject('k').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(S3Error);
    const put = await client.putObject('k', new Uint8Array(1), { ifMatch: '"x"' }).catch((e) => e);
    expect(put).toBeInstanceOf(S3ConcurrentWriteError);
  });
});
