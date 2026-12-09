/**
 * End-to-end encrypted share bundles (ADR 0047, phase 3). Pure and
 * runtime-neutral: the renderer, Worker tests, Electron and the CLI all call
 * the same code.
 *
 * A bundle is the redacted OpenCollection YAML from `prepareCollectionForSync`
 * (the only allowed pre-upload path), prefixed with a one-byte payload header
 * (0 = stored, 1 = gzip), sealed in an AES-256-GCM `EncryptedEnvelopeV1` under a
 * fresh random key with AAD {@link SHARE_AAD}. The key travels only in the
 * share URL's fragment; servers store the envelope and never see the key.
 */
import { Gunzip, gzipSync } from 'fflate';
import {
  decryptEnvelope,
  type EncryptedEnvelopeV1,
  encryptEnvelope,
  exportRawKey,
  generateEnvelopeKey,
  importRawKey,
  SyncCryptoError,
} from '../sync/crypto';
import { prepareCollectionForSync } from '../sync/prepare-collection';
import type { Collection } from '../types';
import { MAX_SHARE_CIPHERTEXT_BYTES, MAX_SHARE_DECOMPRESSED_BYTES } from './contract';

/** Binds a share envelope to its purpose: a sync envelope cannot be replayed as a share. */
export const SHARE_AAD = 'restura-share-v1';

const PAYLOAD_STORED = 0;
const PAYLOAD_GZIP = 1;

export type ShareErrorCode =
  | 'too-large'
  | 'bad-key'
  | 'bad-envelope'
  | 'bad-payload'
  | 'decrypt-failed'
  | 'bad-url'
  | 'not-found'
  | 'expired'
  | 'not-enabled'
  | 'network';

export class ShareError extends Error {
  readonly code: ShareErrorCode;
  constructor(code: ShareErrorCode, message: string) {
    super(message);
    this.name = 'ShareError';
    this.code = code;
  }
}

export interface ShareBundle {
  envelope: EncryptedEnvelopeV1;
  /** Base64url AES-256 key. Goes only in the URL fragment (or is shown to the user). */
  keyFragment: string;
  /** Inline secrets that were blanked before encryption. */
  redactedCount: number;
}

function hasNativeStreams(): boolean {
  return (
    typeof CompressionStream === 'function' &&
    typeof DecompressionStream === 'function' &&
    typeof ReadableStream === 'function' &&
    typeof Response === 'function'
  );
}

function streamOf(bytes: Uint8Array<ArrayBuffer>): ReadableStream<BufferSource> {
  return new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function gzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  if (!hasNativeStreams()) return gzipSync(bytes);
  const stream = streamOf(bytes).pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function tooLarge(): ShareError {
  return new ShareError(
    'too-large',
    `Shared collection is larger than ${MAX_SHARE_DECOMPRESSED_BYTES / 1024 / 1024} MB when decompressed.`
  );
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Inflates with a running byte count; stops the moment the cap is crossed. */
async function gunzipCapped(bytes: Uint8Array<ArrayBuffer>, cap: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (hasNativeStreams()) {
    const reader = streamOf(bytes).pipeThrough(new DecompressionStream('gzip')).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > cap) {
          await reader.cancel().catch(() => undefined);
          throw tooLarge();
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof ShareError) throw error;
      throw new ShareError('bad-payload', 'Shared collection is not valid gzip data.');
    }
    return concat(chunks, total);
  }
  let overflow = false;
  const inflater = new Gunzip((chunk) => {
    if (overflow) return;
    total += chunk.length;
    if (total > cap) overflow = true;
    else chunks.push(chunk);
  });
  try {
    // Feed in slices so the cap is checked between them, not after the whole inflate.
    const SLICE = 16 * 1024;
    for (let i = 0; i < bytes.length && !overflow; i += SLICE) {
      inflater.push(bytes.subarray(i, i + SLICE), i + SLICE >= bytes.length);
    }
  } catch {
    if (!overflow) throw new ShareError('bad-payload', 'Shared collection is not valid gzip data.');
  }
  if (overflow) throw tooLarge();
  return concat(chunks, total);
}

/** Bytes a base64url string decodes to, without decoding it. */
function decodedLength(b64url: string): number {
  return Math.floor((b64url.length * 3) / 4);
}

/**
 * Redact (always, via `prepareCollectionForSync`), compress and encrypt a
 * collection under a fresh key. Throws `too-large` past the ciphertext cap.
 */
export async function createShareBundle(collection: Collection): Promise<ShareBundle> {
  const prepared = prepareCollectionForSync(collection);
  const yaml = new TextEncoder().encode(prepared.bundled);
  if (yaml.length > MAX_SHARE_DECOMPRESSED_BYTES) throw tooLarge();
  const compressed = await gzip(yaml);
  const payload = new Uint8Array(compressed.length + 1);
  payload[0] = PAYLOAD_GZIP;
  payload.set(compressed, 1);
  const key = await generateEnvelopeKey();
  const envelope = await encryptEnvelope(key, payload, SHARE_AAD);
  if (decodedLength(envelope.ct) > MAX_SHARE_CIPHERTEXT_BYTES) {
    throw new ShareError(
      'too-large',
      `This collection is too large to share (over ${MAX_SHARE_CIPHERTEXT_BYTES / 1024 / 1024} MB compressed).`
    );
  }
  return { envelope, keyFragment: await exportRawKey(key), redactedCount: prepared.redactedCount };
}

/**
 * Authenticate, decrypt and decompress a share envelope. Returns the bundled
 * OpenCollection YAML for the import review dialog; it never imports itself.
 */
export async function openShareBundle(
  envelope: EncryptedEnvelopeV1,
  keyFragment: string
): Promise<string> {
  if (typeof envelope?.ct === 'string' && decodedLength(envelope.ct) > MAX_SHARE_CIPHERTEXT_BYTES) {
    throw new ShareError('too-large', 'Shared collection exceeds the 1 MB ciphertext limit.');
  }
  let key: CryptoKey;
  try {
    key = await importRawKey(keyFragment);
  } catch {
    throw new ShareError('bad-key', 'The share link key is malformed.');
  }
  let payload: Uint8Array<ArrayBuffer>;
  try {
    payload = await decryptEnvelope(key, envelope, SHARE_AAD);
  } catch (error) {
    if (error instanceof SyncCryptoError && error.code === 'bad-envelope') {
      throw new ShareError('bad-envelope', error.message);
    }
    if (error instanceof SyncCryptoError && error.code === 'crypto-unavailable') {
      throw error;
    }
    throw new ShareError(
      'decrypt-failed',
      'Could not decrypt the shared collection: wrong key, or the data was modified.'
    );
  }
  const body = payload.subarray(1);
  let text: Uint8Array;
  switch (payload[0]) {
    case PAYLOAD_STORED:
      if (body.length > MAX_SHARE_DECOMPRESSED_BYTES) throw tooLarge();
      text = body;
      break;
    case PAYLOAD_GZIP:
      text = await gunzipCapped(body, MAX_SHARE_DECOMPRESSED_BYTES);
      break;
    default:
      throw new ShareError('bad-payload', 'Unsupported share payload format.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(text);
  } catch {
    throw new ShareError('bad-payload', 'Shared collection is not UTF-8 text.');
  }
}
