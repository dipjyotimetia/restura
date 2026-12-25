/**
 * Backup file format (Settings -> Data). Pure: no Dexie, no stores, only
 * WebCrypto, so it runs the same in the web, self-host and Electron renderers
 * and is unit-testable under node.
 *
 * Formats
 *   - v1 (legacy): `{ version: 6|7, data: { [table]: row[] } }`, plaintext. Still readable;
 *     it carries no manifest, so it cannot be integrity-checked.
 *   - v2: `{ format: 'restura-backup', version: 2, createdAt, appVersion, stores, manifest }`
 *     where `manifest[store] = { sha256, count, persistVersion }` is recomputed on import.
 *   - v2 encrypted: `{ format: 'restura-backup-encrypted', version: 2, kdf: 'PBKDF2-SHA256',
 *     iterations, salt, iv, ciphertext }`; the ciphertext is AES-256-GCM over the v2 JSON.
 *
 * A bad passphrase, a modified or a truncated file must surface as a
 * `BackupError` before anything is written; callers import only a result of
 * `openBackup`.
 */

import { isSideRowName } from './sideRowNames';
import type { StoreName } from './types';
import type { PersistedStoreVersion } from './versionRegistry';

export const BACKUP_FORMAT = 'restura-backup';
export const ENCRYPTED_BACKUP_FORMAT = 'restura-backup-encrypted';
export const BACKUP_VERSION = 2;
export const BACKUP_KDF = 'PBKDF2-SHA256';
/** OWASP 2023 floor for PBKDF2-HMAC-SHA256. Files below it are refused. */
export const MIN_PBKDF2_ITERATIONS = 600_000;
/** Upper bound so a hostile file cannot pin the UI thread in key derivation. */
export const MAX_PBKDF2_ITERATIONS = 10_000_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;

export type BackupErrorCode =
  | 'not-json'
  | 'not-a-backup'
  | 'passphrase-required'
  | 'decrypt-failed'
  | 'unsupported-kdf'
  | 'tampered'
  | 'crypto-unavailable';

export class BackupError extends Error {
  readonly code: BackupErrorCode;
  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}

export type BackupRow = { id?: string; encryptedData?: unknown } & Record<string, unknown>;

export interface BackupManifestEntry {
  sha256: string;
  /** Items inside the store's persisted state (conversations, collections, ...). */
  count: number;
  /** `version` of the persisted blob, or null when the rows hold no persisted blob. */
  persistVersion: number | null;
}

export interface BackupDocumentV2 {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  appVersion: string;
  stores: Record<string, BackupRow[]>;
  manifest: Record<string, BackupManifestEntry>;
}

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  kdf: typeof BACKUP_KDF;
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

export interface OpenedBackup {
  source: 'v1' | 'v2' | 'v2-encrypted';
  /** Hashes were checked against the manifest (v2 only). */
  verified: boolean;
  createdAt?: string;
  appVersion?: string;
  /** Rows per table, ready for `importAllData`. */
  stores: Record<string, BackupRow[]>;
}

/* ------------------------------ crypto helpers ----------------------------- */

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s)
    throw new BackupError('crypto-unavailable', 'WebCrypto is not available in this context.');
  return s;
}

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

function fromBase64(value: unknown, what: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length === 0) {
    throw new BackupError(
      'not-a-backup',
      `This file is not a valid Restura backup (missing ${what}).`
    );
  }
  try {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    throw new BackupError('not-a-backup', `This file is not a valid Restura backup (bad ${what}).`);
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await subtle().digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number
): Promise<CryptoKey> {
  subtle(); // surface `crypto-unavailable` as a BackupError
  const derivePassphraseKey = await loadKdf();
  return derivePassphraseKey(passphrase, salt, { iterations });
}

/**
 * Loaded on use: the envelope crypto module stays out of the entry chunk. A
 * failed chunk load (offline, or a deploy since the page loaded) is reported
 * as such, never as a wrong passphrase.
 */
async function loadKdf(): Promise<typeof import('@shared/sync/crypto').derivePassphraseKey> {
  try {
    return (await import('@shared/sync/crypto')).derivePassphraseKey;
  } catch {
    throw new BackupError(
      'crypto-unavailable',
      'Could not load the backup encryption module. Check your connection or reload the app, then try again.'
    );
  }
}

/** Binds the KDF parameters to the ciphertext so they cannot be swapped without detection. */
function aad(iterations: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    `${ENCRYPTED_BACKUP_FORMAT}|${BACKUP_VERSION}|${BACKUP_KDF}|${iterations}`
  );
}

/* ------------------------------ manifest build ----------------------------- */

function parseRowBlob(row: BackupRow): { state: unknown; version: unknown; rows?: unknown } | null {
  if (typeof row.encryptedData !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(row.encryptedData);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as { state: unknown; version: unknown; rows?: unknown };
  } catch {
    return null;
  }
}

function isEntityRecord(value: unknown): value is Record<string, object> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const values = Object.values(value);
  return values.length > 0 && values.every((v) => typeof v === 'object' && v !== null);
}

/** Items in one persisted state: array lengths plus the size of id-keyed entity maps. */
function countItems(state: unknown): number {
  if (typeof state !== 'object' || state === null) return 0;
  let total = 0;
  for (const field of Object.values(state)) {
    if (Array.isArray(field)) total += field.length;
    else if (isEntityRecord(field)) total += Object.keys(field).length;
  }
  return total;
}

const isQuarantineLike = (row: BackupRow): boolean =>
  typeof row.id === 'string' &&
  (row.id.includes('__undecryptable') || row.id.includes('__unparseable') || isSideRowName(row.id));

/** Count and persisted version of a store's rows; quarantine rows are not user data. */
export function describeRows(
  rows: BackupRow[],
  persistName?: string
): Pick<BackupManifestEntry, 'count' | 'persistVersion'> {
  let count = 0;
  let persistVersion: number | null = null;
  let versionIsPrimary = false;
  for (const row of rows) {
    if (isQuarantineLike(row)) continue;
    const blob = parseRowBlob(row);
    if (!blob) continue;
    count += countItems(blob.state);
    // Entries with rows of their own (persistence/entryRows): the store's row lists them.
    if (Array.isArray(blob.rows)) count += blob.rows.length;
    if (typeof blob.version === 'number') {
      const primary = persistName !== undefined && row.id === persistName;
      if (persistVersion === null || (primary && !versionIsPrimary)) {
        persistVersion = blob.version;
        versionIsPrimary = primary;
      }
    }
  }
  return { count, persistVersion };
}

async function manifestEntry(rows: BackupRow[]): Promise<BackupManifestEntry> {
  return { sha256: await sha256Hex(JSON.stringify(rows)), ...describeRows(rows) };
}

export async function buildBackupV2(
  stores: Record<string, BackupRow[]>,
  meta: { appVersion: string; now?: Date }
): Promise<BackupDocumentV2> {
  const manifest: Record<string, BackupManifestEntry> = {};
  for (const [store, rows] of Object.entries(stores)) manifest[store] = await manifestEntry(rows);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: (meta.now ?? new Date()).toISOString(),
    appVersion: meta.appVersion,
    stores,
    manifest,
  };
}

/** Serialise a backup, encrypting it when a passphrase is given. */
export async function serializeBackup(
  doc: BackupDocumentV2,
  passphrase?: string,
  iterations: number = MIN_PBKDF2_ITERATIONS
): Promise<string> {
  const json = JSON.stringify(doc);
  if (!passphrase) return json;
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(passphrase, salt, iterations);
  const ciphertext = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(iterations) },
    key,
    new TextEncoder().encode(json)
  );
  const envelope: EncryptedBackupEnvelope = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: BACKUP_KDF,
    iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
  };
  return JSON.stringify(envelope);
}

/* --------------------------------- reading --------------------------------- */

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new BackupError(
      'not-json',
      'This file is not a valid Restura backup (not JSON). It may be truncated or damaged.'
    );
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Does this file need a passphrase? Throws `BackupError` when it is not a backup at all. */
export function isEncryptedBackup(text: string): boolean {
  const parsed = asObject(parseJson(text));
  return parsed?.format === ENCRYPTED_BACKUP_FORMAT;
}

async function decryptEnvelope(
  envelope: Record<string, unknown>,
  passphrase: string | undefined
): Promise<string> {
  if (!passphrase) {
    throw new BackupError('passphrase-required', 'This backup is encrypted. Enter its passphrase.');
  }
  if (envelope.kdf !== BACKUP_KDF) {
    throw new BackupError('unsupported-kdf', 'This backup uses an unsupported key derivation.');
  }
  const iterations = envelope.iterations;
  if (
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new BackupError(
      'unsupported-kdf',
      `This backup's key derivation is outside the accepted range (${MIN_PBKDF2_ITERATIONS.toLocaleString('en-US')} or more iterations required).`
    );
  }
  const salt = fromBase64(envelope.salt, 'salt');
  const iv = fromBase64(envelope.iv, 'iv');
  const ciphertext = fromBase64(envelope.ciphertext, 'ciphertext');
  if (iv.length !== IV_BYTES || salt.length < SALT_BYTES) {
    throw new BackupError('not-a-backup', 'This file is not a valid Restura backup (bad header).');
  }
  // Outside the try below: a module that fails to load is not a wrong passphrase.
  await loadKdf();
  try {
    const key = await deriveKey(passphrase, salt, iterations);
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: aad(iterations) },
      key,
      ciphertext
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    throw new BackupError(
      'decrypt-failed',
      'Could not decrypt this backup: the passphrase is wrong, or the file was modified or truncated.'
    );
  }
}

async function verifyManifest(doc: Record<string, unknown>): Promise<Record<string, BackupRow[]>> {
  const stores = asObject(doc.stores);
  const manifest = asObject(doc.manifest);
  if (!stores || !manifest) {
    throw new BackupError(
      'not-a-backup',
      'This file is not a valid Restura backup (no data section).'
    );
  }
  const tamper = (store: string, why: string) =>
    new BackupError(
      'tampered',
      `Integrity check failed for "${store}" (${why}). The backup was modified or damaged; nothing was imported.`
    );
  for (const store of Object.keys(manifest)) {
    if (!(store in stores)) throw tamper(store, 'listed in the manifest but missing from the file');
  }
  const out: Record<string, BackupRow[]> = {};
  for (const [store, rows] of Object.entries(stores)) {
    const entry = asObject(manifest[store]);
    if (!entry) throw tamper(store, 'no manifest entry');
    if (!Array.isArray(rows)) throw tamper(store, 'rows are not a list');
    const actual = await manifestEntry(rows as BackupRow[]);
    if (entry.sha256 !== actual.sha256) throw tamper(store, 'hash mismatch');
    if (entry.count !== actual.count || entry.persistVersion !== actual.persistVersion) {
      throw tamper(store, 'manifest summary mismatch');
    }
    out[store] = rows as BackupRow[];
  }
  return out;
}

/**
 * Parse, decrypt (when needed) and integrity-check a backup file. Nothing is
 * written anywhere; the caller imports only what this returns.
 */
export async function openBackup(text: string, passphrase?: string): Promise<OpenedBackup> {
  let doc = asObject(parseJson(text));
  if (!doc) {
    throw new BackupError(
      'not-a-backup',
      'This file is not a valid Restura backup (no data section).'
    );
  }
  let source: OpenedBackup['source'] = 'v2';
  if (doc.format === ENCRYPTED_BACKUP_FORMAT) {
    const inner = asObject(parseJson(await decryptEnvelope(doc, passphrase)));
    if (!inner) {
      throw new BackupError(
        'decrypt-failed',
        'The decrypted backup is damaged; nothing was imported.'
      );
    }
    doc = inner;
    source = 'v2-encrypted';
  }
  if (doc.format === BACKUP_FORMAT) {
    if (doc.version !== BACKUP_VERSION) {
      throw new BackupError(
        'not-a-backup',
        `This backup was made by a newer Restura (backup format v${String(doc.version)}). Update the app to restore it.`
      );
    }
    const stores = await verifyManifest(doc);
    return {
      source,
      verified: true,
      ...(typeof doc.createdAt === 'string' ? { createdAt: doc.createdAt } : {}),
      ...(typeof doc.appVersion === 'string' ? { appVersion: doc.appVersion } : {}),
      stores,
    };
  }
  // v1: `{ version, data }`, no manifest.
  const data = asObject(doc.data);
  if (!data) {
    throw new BackupError(
      'not-a-backup',
      'This file is not a valid Restura backup (no data section).'
    );
  }
  const stores: Record<string, BackupRow[]> = {};
  for (const [table, rows] of Object.entries(data)) {
    stores[table] = Array.isArray(rows) ? (rows as BackupRow[]) : [];
  }
  return { source: 'v1', verified: false, stores };
}

/* --------------------------------- preview --------------------------------- */

export type MigrationStatus = 'none' | 'will-run' | 'newer-than-app' | 'unknown';

export interface BackupStorePreview {
  store: string;
  items: number;
  persistVersion: number | null;
  currentVersion: number | null;
  migration: MigrationStatus;
}

export interface BackupPreview {
  source: OpenedBackup['source'];
  verified: boolean;
  createdAt?: string;
  appVersion?: string;
  stores: BackupStorePreview[];
  /** Set when restoring would lose data (a store written by a newer app). */
  blocker: string | null;
}

/** Globals are a name-to-text map, which the manifest's own (checked) count leaves out. */
function countGlobals(rows: BackupRow[]): number {
  return rows
    .filter((row) => !isQuarantineLike(row))
    .map((row) => (parseRowBlob(row)?.state as { vars?: object } | undefined)?.vars ?? {})
    .reduce((total, vars) => total + Object.keys(vars).length, 0);
}

export function previewBackup(
  opened: OpenedBackup,
  current: Partial<Record<StoreName, PersistedStoreVersion>>
): BackupPreview {
  const stores: BackupStorePreview[] = [];
  for (const [store, rows] of Object.entries(opened.stores)) {
    if (rows.length === 0) continue;
    const known = current[store as StoreName];
    const { count, persistVersion } = describeRows(rows, known?.persistName);
    const currentVersion = known?.version ?? null;
    let migration: MigrationStatus = 'unknown';
    if (persistVersion !== null && currentVersion !== null) {
      migration =
        persistVersion === currentVersion
          ? 'none'
          : persistVersion < currentVersion
            ? 'will-run'
            : 'newer-than-app';
    }
    const items = store === 'globals' ? countGlobals(rows) : count;
    stores.push({ store, items, persistVersion, currentVersion, migration });
  }
  stores.sort((a, b) => a.store.localeCompare(b.store));
  const newer = stores.filter((s) => s.migration === 'newer-than-app').map((s) => s.store);
  return {
    source: opened.source,
    verified: opened.verified,
    ...(opened.createdAt ? { createdAt: opened.createdAt } : {}),
    ...(opened.appVersion ? { appVersion: opened.appVersion } : {}),
    stores,
    blocker:
      newer.length > 0
        ? `This backup was made by a newer Restura: ${newer.join(', ')} use a data format this version cannot read. Update the app to restore it.`
        : null,
  };
}
