import { describe, expect, it } from 'vitest';
import type { FetcherRequest, FetcherResponse } from '../../protocol/types';
import { SyncConflictError } from '../types';
import {
  createS3Client,
  createSigningTransport,
  parseListObjectsV2,
  resolveS3ObjectUrl,
  S3Error,
  type S3Location,
} from './client';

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
  });
});
