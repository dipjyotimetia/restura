/**
 * Key material for encrypted bucket sync (ADR 0047, phase 4). A passphrase is
 * stretched with PBKDF2-SHA256 (params live in the bucket's
 * `restura-sync.json`), then split with HKDF into an AES-256-GCM key for
 * envelopes and an HMAC-SHA256 key for blob addresses, so a blob name never
 * reveals the plaintext hash.
 *
 * Remote KDF params are attacker-controlled (anyone with write access to the
 * bucket can edit them): {@link assertKdfParamsSafe} runs before every
 * derivation so a hostile bucket cannot downgrade the work factor.
 */
import {
  base64UrlDecode,
  base64UrlEncode,
  derivePassphraseKey,
  MIN_PBKDF2_ITERATIONS,
  randomBytes,
  SyncCryptoError,
} from './crypto';

export const MAX_SYNC_PBKDF2_ITERATIONS = 10_000_000;
export const MIN_SYNC_SALT_BYTES = 16;
const MAX_SYNC_SALT_BYTES = 64;

export interface SyncKdfParams {
  iterations: number;
  /** base64url salt. */
  salt: string;
}

export interface SyncKeys {
  /** AES-256-GCM key for every envelope. */
  enc: CryptoKey;
  /** HMAC-SHA256 key for content addresses. */
  mac: CryptoKey;
  kdf: SyncKdfParams;
}

export function newKdfParams(): SyncKdfParams {
  return {
    iterations: MIN_PBKDF2_ITERATIONS,
    salt: base64UrlEncode(randomBytes(MIN_SYNC_SALT_BYTES)),
  };
}

export interface KdfFloorOptions {
  /** Defaults to the 600,000 floor. Lowered only by tests. */
  minIterations?: number;
}

/** Throws unless `raw` is a well-formed KDF param set within the safe bounds. */
export function assertKdfParamsSafe(raw: unknown, options: KdfFloorOptions = {}): SyncKdfParams {
  const min = options.minIterations ?? MIN_PBKDF2_ITERATIONS;
  const fail = (why: string): never => {
    throw new SyncCryptoError('bad-kdf-params', `Refusing the bucket's key settings: ${why}.`);
  };
  if (!raw || typeof raw !== 'object') return fail('missing');
  const { iterations, salt } = raw as Record<string, unknown>;
  if (
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < min ||
    iterations > MAX_SYNC_PBKDF2_ITERATIONS
  ) {
    fail(`PBKDF2 iterations must be between ${min} and ${MAX_SYNC_PBKDF2_ITERATIONS}`);
  }
  if (typeof salt !== 'string') return fail('salt is not a string');
  let bytes: Uint8Array;
  try {
    bytes = base64UrlDecode(salt);
  } catch {
    return fail('salt is not base64url');
  }
  if (bytes.length < MIN_SYNC_SALT_BYTES || bytes.length > MAX_SYNC_SALT_BYTES) {
    fail(`salt must be ${MIN_SYNC_SALT_BYTES}-${MAX_SYNC_SALT_BYTES} bytes`);
  }
  return { iterations: iterations as number, salt };
}

const encoder = new TextEncoder();

export async function deriveSyncKeys(
  passphrase: string,
  params: SyncKdfParams,
  options: KdfFloorOptions = {}
): Promise<SyncKeys> {
  const kdf = assertKdfParamsSafe(params, options);
  if (!passphrase) throw new SyncCryptoError('bad-key', 'A passphrase is required.');
  const master = await derivePassphraseKey(passphrase, base64UrlDecode(kdf.salt), {
    iterations: kdf.iterations,
    extractable: true,
  });
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', master)) as ArrayBuffer);
  const hkdf = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const hkdfParams = (info: string) => ({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: new Uint8Array(0),
    info: encoder.encode(info),
  });
  const enc = await crypto.subtle.deriveKey(
    hkdfParams('restura-sync/v1/enc'),
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  const mac = await crypto.subtle.deriveKey(
    hkdfParams('restura-sync/v1/mac'),
    hkdf,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign']
  );
  raw.fill(0);
  return { enc, mac, kdf };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Blob address: keyed HMAC (base64url, 43 chars) when encrypted, else SHA-256 hex. */
export async function blobAddress(keys: SyncKeys | undefined, plaintext: Uint8Array) {
  if (!keys) return sha256Hex(plaintext);
  const mac = await crypto.subtle.sign('HMAC', keys.mac, plaintext.slice());
  return base64UrlEncode(new Uint8Array(mac));
}

export function sameKdf(a: SyncKdfParams, b: { iterations?: unknown; salt?: unknown }): boolean {
  return a.iterations === b.iterations && a.salt === b.salt;
}
