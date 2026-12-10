/**
 * Runtime-neutral WebCrypto helpers for collection sync and share links
 * (ADR 0047). Works in the browser, the Worker, Electron and Node (all expose
 * `globalThis.crypto.subtle`). No I/O, no backend-only imports.
 *
 * The envelope is versioned and parsed strictly: an unknown version, algorithm
 * or field is refused rather than guessed at, so a future v2 cannot be
 * downgraded into v1 handling.
 */

/** OWASP 2023 floor for PBKDF2-HMAC-SHA256 (same floor as encrypted backups). */
export const MIN_PBKDF2_ITERATIONS = 600_000;
/** Ceiling so a hostile stored count cannot pin the CPU (same ceiling as encrypted backups). */
export const MAX_PBKDF2_ITERATIONS = 10_000_000;
export const MIN_PBKDF2_SALT_BYTES = 16;
export const AES_GCM_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;

export type SyncCryptoErrorCode =
  | 'crypto-unavailable'
  | 'bad-base64url'
  | 'bad-envelope'
  | 'bad-key'
  | 'bad-kdf-params'
  | 'decrypt-failed';

export class SyncCryptoError extends Error {
  readonly code: SyncCryptoErrorCode;
  constructor(code: SyncCryptoErrorCode, message: string) {
    super(message);
    this.name = 'SyncCryptoError';
    this.code = code;
  }
}

/** Versioned AES-256-GCM envelope. `iv` and `ct` (ciphertext + tag) are base64url. */
export interface EncryptedEnvelopeV1 {
  v: 1;
  alg: 'A256GCM';
  iv: string;
  ct: string;
}

// Bare `crypto` below: the Worker's types declare it as a global, not on globalThis.
function webCrypto(): Crypto {
  if (typeof crypto === 'undefined' || !crypto?.subtle) {
    throw new SyncCryptoError('crypto-unavailable', 'WebCrypto is not available.');
  }
  return crypto;
}

function subtle(): SubtleCrypto {
  return webCrypto().subtle;
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return webCrypto().getRandomValues(new Uint8Array(length));
}

/* --------------------------------- base64url -------------------------------- */

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/**
 * Decodes unpadded base64url; rejects padding, `+`, `/`, impossible lengths and
 * non-canonical encodings (non-zero trailing bits), so each value has exactly
 * one accepted spelling.
 */
export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || !BASE64URL.test(value) || value.length % 4 === 1) {
    throw new SyncCryptoError('bad-base64url', 'Value is not unpadded base64url.');
  }
  const padded = value.replaceAll('-', '+').replaceAll('_', '/');
  let binary: string;
  try {
    binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  } catch {
    throw new SyncCryptoError('bad-base64url', 'Value is not unpadded base64url.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (base64UrlEncode(bytes) !== value) {
    throw new SyncCryptoError('bad-base64url', 'Value is not canonical base64url.');
  }
  return bytes;
}

/* ----------------------------------- keys ----------------------------------- */

/** A random AES-256-GCM key. Extractable so it can travel in a URL fragment. */
export async function generateEnvelopeKey(): Promise<CryptoKey> {
  const key = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  return key as CryptoKey;
}

/** Raw key bytes as base64url (the `#fragment` form of a share link). */
export async function exportRawKey(key: CryptoKey): Promise<string> {
  return base64UrlEncode(new Uint8Array((await subtle().exportKey('raw', key)) as ArrayBuffer));
}

export async function importRawKey(raw: string, extractable = false): Promise<CryptoKey> {
  const bytes = base64UrlDecode(raw);
  if (bytes.length !== AES_GCM_KEY_BYTES) {
    throw new SyncCryptoError('bad-key', 'Key must be 32 bytes (AES-256).');
  }
  return subtle().importKey('raw', bytes, { name: 'AES-GCM' }, extractable, ['encrypt', 'decrypt']);
}

export interface DerivePassphraseKeyOptions {
  /** Defaults to {@link MIN_PBKDF2_ITERATIONS}; must pass {@link assertKdfParams}. */
  iterations?: number;
  extractable?: boolean;
}

/**
 * Refuses PBKDF2 parameters outside the accepted range: an integer iteration
 * count in [{@link MIN_PBKDF2_ITERATIONS}, {@link MAX_PBKDF2_ITERATIONS}] and a
 * salt of at least {@link MIN_PBKDF2_SALT_BYTES} bytes. Call it on stored
 * parameters before deriving so a tampered file cannot weaken the KDF.
 */
export function assertKdfParams(params: { iterations: number; salt: Uint8Array }): void {
  const { iterations, salt } = params;
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new SyncCryptoError(
      'bad-kdf-params',
      `PBKDF2 iterations must be an integer from ${MIN_PBKDF2_ITERATIONS} to ${MAX_PBKDF2_ITERATIONS}.`
    );
  }
  if (!(salt instanceof Uint8Array) || salt.length < MIN_PBKDF2_SALT_BYTES) {
    throw new SyncCryptoError(
      'bad-kdf-params',
      `PBKDF2 salt must be at least ${MIN_PBKDF2_SALT_BYTES} bytes.`
    );
  }
}

/**
 * PBKDF2-HMAC-SHA256 → AES-256-GCM key. The passphrase is NFKC-normalised so
 * the same typed passphrase derives the same key on every OS keyboard.
 */
export async function derivePassphraseKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  options: DerivePassphraseKeyOptions = {}
): Promise<CryptoKey> {
  const iterations = options.iterations ?? MIN_PBKDF2_ITERATIONS;
  assertKdfParams({ iterations, salt });
  const material = await subtle().importKey(
    'raw',
    new TextEncoder().encode(passphrase.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    options.extractable ?? false,
    ['encrypt', 'decrypt']
  );
}

/* --------------------------------- envelope --------------------------------- */

/**
 * Prefixed to every caller AAD so the envelope header (version + algorithm)
 * is authenticated: a v1 ciphertext cannot be relabelled as another format.
 */
export const ENVELOPE_AAD_PREFIX = 'restura-envelope:v1:A256GCM:';

/** Caller context bound into the ciphertext (e.g. `share:<id>`). Required and non-empty. */
export type EnvelopeAad = string | Uint8Array<ArrayBuffer>;

function envelopeAad(aad: EnvelopeAad): Uint8Array<ArrayBuffer> {
  const callerBytes =
    typeof aad === 'string'
      ? new TextEncoder().encode(aad)
      : aad instanceof Uint8Array
        ? aad
        : undefined;
  if (!callerBytes || callerBytes.length === 0) {
    throw new SyncCryptoError('bad-envelope', 'Envelope AAD must be a non-empty string or bytes.');
  }
  const prefix = new TextEncoder().encode(ENVELOPE_AAD_PREFIX);
  const bound = new Uint8Array(prefix.length + callerBytes.length);
  bound.set(prefix);
  bound.set(callerBytes, prefix.length);
  return bound;
}

export async function encryptEnvelope(
  key: CryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
  aad: EnvelopeAad
): Promise<EncryptedEnvelopeV1> {
  const additionalData = envelopeAad(aad);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData }, key, plaintext);
  return { v: 1, alg: 'A256GCM', iv: base64UrlEncode(iv), ct: base64UrlEncode(new Uint8Array(ct)) };
}

/**
 * Decrypts and authenticates; any tamper, wrong key or wrong AAD is
 * `decrypt-failed`. A missing WebCrypto stays `crypto-unavailable`.
 */
export async function decryptEnvelope(
  key: CryptoKey,
  envelope: EncryptedEnvelopeV1,
  aad: EnvelopeAad
): Promise<Uint8Array<ArrayBuffer>> {
  const checked = validateEnvelope(envelope);
  const additionalData = envelopeAad(aad);
  const iv = base64UrlDecode(checked.iv);
  const ct = base64UrlDecode(checked.ct);
  const s = subtle();
  try {
    return new Uint8Array(await s.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ct));
  } catch {
    throw new SyncCryptoError(
      'decrypt-failed',
      'Could not decrypt: wrong key, or the data was modified.'
    );
  }
}

export function serializeEnvelope(envelope: EncryptedEnvelopeV1): string {
  const { v, alg, iv, ct } = validateEnvelope(envelope);
  return JSON.stringify({ v, alg, iv, ct });
}

export function parseEnvelope(text: string): EncryptedEnvelopeV1 {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SyncCryptoError('bad-envelope', 'Envelope is not JSON.');
  }
  return validateEnvelope(raw);
}

const ENVELOPE_KEYS = ['alg', 'ct', 'iv', 'v'];
/** AES-GCM tag alone is 16 bytes: anything shorter cannot be a ciphertext. */
const MIN_CT_BYTES = 16;

function validateEnvelope(raw: unknown): EncryptedEnvelopeV1 {
  const fail = (why: string): never => {
    throw new SyncCryptoError('bad-envelope', `Invalid encrypted envelope: ${why}.`);
  };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail('not an object');
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== ENVELOPE_KEYS.length || keys.some((k, i) => k !== ENVELOPE_KEYS[i])) {
    fail('unexpected fields');
  }
  if (record.v !== 1) fail('unsupported version');
  if (record.alg !== 'A256GCM') fail('unsupported algorithm');
  if (typeof record.iv !== 'string' || typeof record.ct !== 'string') fail('iv/ct not strings');
  const decode = (value: string, what: string) => {
    try {
      return base64UrlDecode(value);
    } catch {
      return fail(`${what} is not base64url`);
    }
  };
  if (decode(record.iv as string, 'iv').length !== AES_GCM_IV_BYTES) fail('iv must be 12 bytes');
  if (decode(record.ct as string, 'ct').length < MIN_CT_BYTES) fail('ciphertext too short');
  return { v: 1, alg: 'A256GCM', iv: record.iv as string, ct: record.ct as string };
}
