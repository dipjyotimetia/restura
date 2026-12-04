// @vitest-environment node
/**
 * Root-suite coverage of the CLI's Content-Encoding decoding
 * (`cli/src/runner/responseDecode.ts`): every supported coding, stacked
 * codings (order, three-layer cap), the per-stage decompressed-size cap, and
 * the responses that carry nothing to decode.
 */
import { Readable } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import {
  brotliCompressSync,
  deflateSync,
  gzipSync,
  constants as zlibConstants,
  zstdCompressSync,
} from 'node:zlib';
import { MAX_RESPONSE_SIZE } from '@shared/protocol/http-proxy';
import { describe, expect, it } from 'vitest';
import { decodeResponseBody, parseContentEncoding } from '../../cli/src/runner/responseDecode';

const PAYLOAD = 'hello decoded world';

const source = (bytes: Buffer | string) => Readable.from([Buffer.from(bytes)]);

describe('parseContentEncoding', () => {
  it('is empty for an absent header', () => {
    expect(parseContentEncoding(undefined)).toEqual([]);
  });

  it('lowercases, trims and drops identity and empty members', () => {
    expect(parseContentEncoding(' GZip , identity,, Br ')).toEqual(['gzip', 'br']);
  });

  it('joins a repeated header array in order', () => {
    expect(parseContentEncoding(['deflate', 'gzip, br'])).toEqual(['deflate', 'gzip', 'br']);
  });
});

describe('decodeResponseBody: supported codings', () => {
  it.each([
    ['gzip', () => gzipSync(PAYLOAD)],
    ['x-gzip', () => gzipSync(PAYLOAD)],
    ['deflate', () => deflateSync(PAYLOAD)],
    ['br', () => brotliCompressSync(PAYLOAD)],
    ['zstd', () => zstdCompressSync(PAYLOAD)],
  ])('decodes %s', async (coding, compress) => {
    const { body, decoded } = decodeResponseBody(source(compress()), coding, 'GET', 200);
    expect(decoded).toBe(true);
    expect(await streamText(body)).toBe(PAYLOAD);
  });

  it('is case-insensitive about the coding name', async () => {
    const { body, decoded } = decodeResponseBody(source(gzipSync(PAYLOAD)), 'GZIP', 'GET', 200);
    expect(decoded).toBe(true);
    expect(await streamText(body)).toBe(PAYLOAD);
  });

  it('decodes stacked codings last-applied-first (two and three layers)', async () => {
    const two = gzipSync(deflateSync(PAYLOAD));
    const a = decodeResponseBody(source(two), 'deflate, gzip', 'GET', 200);
    expect(await streamText(a.body)).toBe(PAYLOAD);

    const three = brotliCompressSync(gzipSync(deflateSync(PAYLOAD)));
    const b = decodeResponseBody(source(three), ['deflate', 'gzip', 'br'], 'GET', 200);
    expect(b.decoded).toBe(true);
    expect(await streamText(b.body)).toBe(PAYLOAD);
  });

  it('ignores identity members when counting and ordering codings', async () => {
    const { body, decoded } = decodeResponseBody(
      source(gzipSync(PAYLOAD)),
      'identity, gzip, identity',
      'GET',
      200
    );
    expect(decoded).toBe(true);
    expect(await streamText(body)).toBe(PAYLOAD);
  });
});

describe('decodeResponseBody: left raw', () => {
  it('leaves HEAD, 204 and 304 responses alone even when a coding is declared', () => {
    const raw = source('');
    for (const [method, status] of [
      ['HEAD', 200],
      ['GET', 204],
      ['GET', 304],
    ] as const) {
      const out = decodeResponseBody(raw, 'gzip', method, status);
      expect(out).toEqual({ body: raw, decoded: false });
    }
  });

  it('leaves a body with no coding or only identity untouched', () => {
    const raw = source(PAYLOAD);
    expect(decodeResponseBody(raw, undefined, 'GET', 200)).toEqual({ body: raw, decoded: false });
    expect(decodeResponseBody(raw, 'identity', 'GET', 200)).toEqual({ body: raw, decoded: false });
  });

  it('leaves more than three stacked codings raw (amplification guard)', () => {
    const raw = source(PAYLOAD);
    const out = decodeResponseBody(raw, 'gzip, gzip, gzip, gzip', 'GET', 200);
    expect(out).toEqual({ body: raw, decoded: false });
  });

  it('leaves the body raw when any coding is unsupported', () => {
    const raw = source(PAYLOAD);
    expect(decodeResponseBody(raw, 'gzip, compress', 'GET', 200)).toEqual({
      body: raw,
      decoded: false,
    });
    expect(decodeResponseBody(raw, 'constructor', 'GET', 200)).toEqual({
      body: raw,
      decoded: false,
    });
  });

  it('reports a declared-empty body as decoded without running a decompressor', async () => {
    const raw = source('');
    const out = decodeResponseBody(raw, 'gzip', 'GET', 200, ' 0 ');
    expect(out.decoded).toBe(true);
    expect(out.body).toBe(raw);
    expect(await streamText(out.body)).toBe('');
  });

  it('still decodes when content-length is non-zero', async () => {
    const gz = gzipSync(PAYLOAD);
    const out = decodeResponseBody(source(gz), 'gzip', 'GET', 200, String(gz.length));
    expect(await streamText(out.body)).toBe(PAYLOAD);
  });
});

describe('decodeResponseBody: failures', () => {
  it('errors the output stream on a corrupt body', async () => {
    const { body } = decodeResponseBody(source('definitely not gzip'), 'gzip', 'GET', 200);
    await expect(streamText(body)).rejects.toThrow();
  });

  it('caps the decompressed size at the shared response limit', async () => {
    const bomb = gzipSync(Buffer.alloc(MAX_RESPONSE_SIZE + 1024, 0));
    const { body } = decodeResponseBody(source(bomb), 'gzip', 'GET', 200);
    await expect(streamText(body)).rejects.toThrow(/Response too large/);
  });

  it('caps each stage of a stacked body, not just the final output', async () => {
    // The inner layer inflates past the cap; the outer layer's own output stays small.
    const inner = gzipSync(Buffer.alloc(MAX_RESPONSE_SIZE + 1024, 0), {
      level: zlibConstants.Z_BEST_COMPRESSION,
    });
    const stacked = brotliCompressSync(inner);
    const { body } = decodeResponseBody(source(stacked), 'gzip, br', 'GET', 200);
    await expect(streamText(body)).rejects.toThrow(/Response too large/);
  });

  it('lets a body just under the cap through', async () => {
    const big = 'a'.repeat(1024 * 1024);
    const { body } = decodeResponseBody(source(gzipSync(big)), 'gzip', 'GET', 200);
    expect((await streamText(body)).length).toBe(big.length);
  });
});
