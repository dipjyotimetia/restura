import { describe, expect, it } from 'vitest';
import type { S3Credentials, S3Location } from './client';
import { fromWireRequest, fromWireResponse, toWireRequest, toWireResponse } from './wire';
import { decodeXmlEntities, parseListObjectsV2, parseS3ErrorCode } from './xml';

const location: S3Location = {
  endpoint: 'https://s3.us-east-1.amazonaws.com',
  region: 'us-east-1',
  bucket: 'b-1',
  addressing: 'path',
};
const credentials: S3Credentials = { accessKeyId: 'AK', secretAccessKey: 'SK' };

describe('decodeXmlEntities', () => {
  it('decodes the predefined entities and numeric references', () => {
    expect(decodeXmlEntities('&lt;&gt;&amp;&quot;&apos;')).toBe(`<>&"'`);
    expect(decodeXmlEntities('&#65;&#x42;&#x1F600;')).toBe('AB\u{1F600}');
  });

  it('drops references beyond the Unicode range', () => {
    expect(decodeXmlEntities('a&#x110000;b&#99999999;c')).toBe('abc');
  });

  it('leaves unknown entities alone', () => {
    expect(decodeXmlEntities('&nbsp;')).toBe('&nbsp;');
  });
});

describe('parseListObjectsV2', () => {
  it('skips entries without a key and defaults bad or missing sizes to 0', () => {
    const page = parseListObjectsV2(
      '<ListBucketResult>' +
        '<Contents><Size>5</Size></Contents>' +
        '<Contents><Key>a</Key></Contents>' +
        '<Contents><Key>b</Key><Size>huge</Size><ETag>&quot;e&quot;</ETag></Contents>' +
        '<IsTruncated>false</IsTruncated>' +
        '</ListBucketResult>'
    );
    expect(page).toEqual({
      keys: [
        { key: 'a', size: 0, etag: undefined },
        { key: 'b', size: 0, etag: '"e"' },
      ],
      isTruncated: false,
      nextContinuationToken: undefined,
    });
  });

  it('accepts an empty key element', () => {
    expect(parseListObjectsV2('<Contents><Key></Key></Contents>').keys).toEqual([
      { key: '', size: 0, etag: undefined },
    ]);
  });
});

describe('parseS3ErrorCode', () => {
  it('returns only plain identifier codes', () => {
    expect(parseS3ErrorCode('<Error><Code>SlowDown</Code></Error>')).toBe('SlowDown');
    expect(parseS3ErrorCode('<Error><Code>evil <script></Code></Error>')).toBeUndefined();
    expect(parseS3ErrorCode('<Error></Error>')).toBeUndefined();
  });
});

describe('S3 sync wire mapping', () => {
  it('maps each method to its op and carries conditional headers and the body', () => {
    const put = toWireRequest(
      {
        method: 'PUT',
        key: 'k',
        headers: { 'if-match': '"m"', 'if-none-match': '*', 'content-type': 'text/yaml' },
        body: new Uint8Array([1, 2, 3]),
      },
      location,
      credentials
    );
    expect(put).toMatchObject({
      op: 'put',
      ifMatch: '"m"',
      ifNoneMatch: '*',
      contentType: 'text/yaml',
    });
    expect(fromWireRequest(put)).toEqual({
      method: 'PUT',
      key: 'k',
      headers: { 'if-match': '"m"', 'if-none-match': '*', 'content-type': 'text/yaml' },
      body: new Uint8Array([1, 2, 3]),
    });

    expect(toWireRequest({ method: 'GET', key: 'k' }, location, credentials).op).toBe('get');
    expect(toWireRequest({ method: 'HEAD', key: 'k' }, location, credentials).op).toBe('head');
    const del = toWireRequest({ method: 'DELETE', key: 'k' }, location, credentials);
    expect(del.op).toBe('delete');
    expect(fromWireRequest(del)).toEqual({ method: 'DELETE', key: 'k', headers: {} });
  });

  it('drops an if-none-match other than *', () => {
    expect(
      toWireRequest(
        { method: 'PUT', key: 'k', headers: { 'if-none-match': '"etag"' } },
        location,
        credentials
      )
    ).not.toHaveProperty('ifNoneMatch');
  });

  it('round-trips list requests with and without a continuation token', () => {
    const first = toWireRequest(
      { method: 'GET', key: '', query: { 'list-type': '2' } },
      location,
      credentials
    );
    expect(first).toMatchObject({ op: 'list', prefix: '' });
    expect(first).not.toHaveProperty('continuationToken');
    expect(fromWireRequest(first)).toEqual({
      method: 'GET',
      key: '',
      query: { 'list-type': '2', prefix: '' },
    });

    const next = toWireRequest(
      {
        method: 'GET',
        key: '',
        query: { 'list-type': '2', prefix: 'p/', 'continuation-token': 't' },
      },
      location,
      credentials
    );
    expect(fromWireRequest(next).query).toEqual({
      'list-type': '2',
      prefix: 'p/',
      'continuation-token': 't',
    });
    expect(fromWireRequest({ ...next, prefix: undefined }).query?.prefix).toBe('');
  });

  it('ignores a body on a non-put op', () => {
    const wire = toWireRequest({ method: 'GET', key: 'k' }, location, credentials);
    expect(fromWireRequest({ ...wire, body: 'AQID' })).not.toHaveProperty('body');
  });

  it('round-trips responses, omitting empty fields', () => {
    expect(toWireResponse({ status: 204, body: new Uint8Array(0) })).toEqual({ status: 204 });
    const full = toWireResponse({
      status: 503,
      etag: '"e"',
      retryAfter: '2',
      body: new Uint8Array([9]),
    });
    expect(full).toMatchObject({ status: 503, etag: '"e"', retryAfter: '2' });
    expect(fromWireResponse(full)).toEqual({
      status: 503,
      etag: '"e"',
      retryAfter: '2',
      body: new Uint8Array([9]),
    });
    expect(fromWireResponse({ status: 404 })).toEqual({ status: 404, body: new Uint8Array(0) });
  });
});
