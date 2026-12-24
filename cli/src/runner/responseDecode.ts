import { PassThrough, pipeline, type Readable, Transform } from 'node:stream';
import {
  createBrotliDecompress,
  createGunzip,
  createZstdDecompress,
  constants as zlibConstants,
} from 'node:zlib';
import { createDeflateDecoder } from '@shared/protocol/deflate-decoder';
import { MAX_RESPONSE_SIZE, responseTooLargeMessage } from '@shared/protocol/proxy-limits';

/**
 * Content-Encoding decoding for the CLI's undici fetcher — the CLI counterpart
 * of `electron/main/handlers/http-response-stream.ts` (the CLI never imports
 * Electron main). undici's low-level `request` does not decompress, so without
 * this a gzip body reached tests and reporters as raw bytes.
 */

/** Most stacked codings decoded; a longer list is left raw (amplification guard). */
const MAX_STACKED_CODINGS = 3;
/** RFC 9659 §3: the zstd window HTTP recipients must support is 8 MB. */
const ZSTD_WINDOW_LOG_MAX = 23;

const DECOMPRESSORS: Readonly<Record<string, () => Transform>> = {
  gzip: () => createGunzip(),
  'x-gzip': () => createGunzip(),
  br: () => createBrotliDecompress(),
  deflate: createDeflateDecoder,
  zstd: () =>
    createZstdDecompress({ params: { [zlibConstants.ZSTD_d_windowLogMax]: ZSTD_WINDOW_LOG_MAX } }),
};

/** Ordered coding list (RFC 9110 §8.4); `identity` and empty members dropped. */
export function parseContentEncoding(encoding: string | readonly string[] | undefined): string[] {
  if (encoding === undefined) return [];
  const raw = typeof encoding === 'string' ? encoding : encoding.join(',');
  return raw
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token !== '' && token !== 'identity');
}

function sizeCap(maxBytes: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, callback) {
      total += chunk.length;
      if (total > maxBytes) {
        callback(new Error(responseTooLargeMessage(maxBytes)));
        return;
      }
      callback(null, chunk);
    },
  });
}

/**
 * Decode `source` per `encoding`. `decoded` is false (and `body` is `source`)
 * when there is nothing to decode, a coding is unsupported, or the list is too
 * long; HEAD / 204 / 304 carry no content, so nothing is decoded for them.
 * The decompressed size is capped at every stage.
 */
export function decodeResponseBody(
  source: Readable,
  encoding: string | readonly string[] | undefined,
  method: string,
  status: number,
  contentLength?: string,
  maxBytes = MAX_RESPONSE_SIZE
): { body: Readable; decoded: boolean } {
  if (method === 'HEAD' || status === 204 || status === 304)
    return { body: source, decoded: false };
  const codings = parseContentEncoding(encoding);
  if (codings.length === 0 || codings.length > MAX_STACKED_CODINGS) {
    return { body: source, decoded: false };
  }
  if (!codings.every((c) => Object.hasOwn(DECOMPRESSORS, c))) {
    return { body: source, decoded: false };
  }
  // A declared-empty body has no compressed stream (zlib would report EOF).
  if (contentLength?.trim() === '0') return { body: source, decoded: true };
  const stages: Transform[] = [];
  // The last-listed coding was applied last, so it is decoded first.
  for (const coding of [...codings].reverse()) {
    stages.push(DECOMPRESSORS[coding]!(), sizeCap(maxBytes));
  }
  const output = new PassThrough();
  pipeline([source, ...stages, output], () => {
    // Errors surface from `output`.
  });
  return { body: output, decoded: true };
}
