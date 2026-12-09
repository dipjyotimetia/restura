/**
 * `CollectionSyncProvider` over an S3-compatible bucket (ADR 0047, phase 4).
 *
 * Layout under the user's prefix:
 *   <prefix>/restura-sync.json                         KDF params (no key material)
 *   <prefix>/collections/<collectionId>/manifest.json   mutable; CAS via If-Match,
 *                                                      created with If-None-Match: *
 *   <prefix>/collections/<collectionId>/blobs/<addr>    immutable; If-None-Match: *
 *
 * A 412 on a blob write means the same content already exists (content
 * addressing), so it is success. A 412 on the manifest is a lost race and
 * surfaces as `SyncConflictError` for the engine to re-merge.
 */
import {
  assertKdfParamsSafe,
  type KdfFloorOptions,
  newKdfParams,
  type SyncKdfParams,
} from '../engine-crypto';
import {
  type CollectionSyncProvider,
  isSyncConflictError,
  type PutManifestOptions,
  type RemoteRef,
  type SyncManifest,
} from '../types';
import { type S3Client, S3Error } from './client';

export const SYNC_CONFIG_FILE = 'restura-sync.json';
const COLLECTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const OBJECT_PATH_RE = /^blobs\/[A-Za-z0-9_-]{16,128}$/;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

/** `a//b/` → `a/b/`; empty stays empty. Refuses `.`/`..` segments. */
export function normalizeSyncPrefix(prefix: string): string {
  const segments = prefix.split('/').filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.length > 255 || /[\\\0]/.test(seg)) {
      throw new S3Error('invalid-config', 'The bucket prefix is not valid.');
    }
  }
  return segments.length > 0 ? `${segments.join('/')}/` : '';
}

export function assertSyncCollectionId(collectionId: string): void {
  if (!COLLECTION_ID_RE.test(collectionId) || collectionId === '.' || collectionId === '..') {
    throw new S3Error('invalid-config', 'The collection id cannot be used in a bucket key.');
  }
}

export function collectionRootKey(prefix: string, collectionId: string): string {
  assertSyncCollectionId(collectionId);
  return `${normalizeSyncPrefix(prefix)}collections/${collectionId}/`;
}

export interface S3SyncProviderOptions {
  client: S3Client;
  prefix: string;
  collectionId: string;
}

export class S3SyncProvider implements CollectionSyncProvider {
  readonly channel = 's3' as const;
  private readonly client: S3Client;
  private readonly root: string;
  private readonly collectionId: string;

  constructor(options: S3SyncProviderOptions) {
    this.client = options.client;
    this.collectionId = options.collectionId;
    this.root = collectionRootKey(options.prefix, options.collectionId);
  }

  private objectKey(path: string): string {
    if (!OBJECT_PATH_RE.test(path)) {
      throw new S3Error('invalid-config', 'Refusing an object path outside the blob store.');
    }
    return `${this.root}${path}`;
  }

  async getManifest(signal?: AbortSignal): Promise<RemoteRef | null> {
    const res = await this.client.getObject(`${this.root}manifest.json`, signal);
    if (!res) return null;
    if (res.bytes.byteLength > MAX_MANIFEST_BYTES) {
      throw new S3Error('too-large', 'The remote manifest is too large.');
    }
    if (!res.etag) throw new S3Error('bad-response', 'The bucket did not return an ETag.');
    return { value: parseManifest(res.bytes, this.collectionId), etag: res.etag };
  }

  async getObject(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.client.getObject(this.objectKey(path), signal);
    if (!res) throw new S3Error('not-found', 'A synced object is missing from the bucket.', 404);
    return res.bytes;
  }

  async putObject(path: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.putObject(this.objectKey(path), bytes, {
        ifNoneMatch: '*',
        contentType: 'application/octet-stream',
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      // Immutable, content-addressed: an existing object holds these bytes.
      if (isSyncConflictError(error)) return;
      throw error;
    }
  }

  async deleteObject(path: string, signal?: AbortSignal): Promise<void> {
    await this.client.deleteObject(this.objectKey(path), signal);
  }

  async putManifest(
    manifest: SyncManifest,
    options: PutManifestOptions,
    signal?: AbortSignal
  ): Promise<string> {
    const key = `${this.root}manifest.json`;
    const { etag } = await this.client.putObject(
      key,
      new TextEncoder().encode(JSON.stringify(manifest)),
      {
        contentType: 'application/json',
        ...(options.ifMatch === null
          ? { ifNoneMatch: '*' as const }
          : { ifMatch: options.ifMatch }),
        ...(signal ? { signal } : {}),
      }
    );
    if (etag) return etag;
    const head = await this.client.headObject(key, signal);
    if (!head?.etag) throw new S3Error('bad-response', 'The bucket did not return an ETag.');
    return head.etag;
  }
}

function parseManifest(bytes: Uint8Array, collectionId: string): SyncManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new S3Error('bad-response', 'The remote manifest is not JSON.');
  }
  const m = raw as Partial<SyncManifest>;
  if (
    m?.format !== 'restura-sync-manifest' ||
    m.version !== 1 ||
    m.collectionId !== collectionId ||
    typeof m.revision !== 'number' ||
    !Number.isInteger(m.revision) ||
    m.revision < 1 ||
    typeof m.updatedAt !== 'string' ||
    !Array.isArray(m.objects) ||
    !m.objects.every(
      (o) =>
        o &&
        typeof o.path === 'string' &&
        typeof o.sha256 === 'string' &&
        typeof o.size === 'number' &&
        typeof o.encrypted === 'boolean'
    )
  ) {
    throw new S3Error('bad-response', 'The remote manifest is not a Restura sync manifest.');
  }
  return m as SyncManifest;
}

/* ------------------------------ restura-sync.json ----------------------------- */

interface SyncConfigFile {
  format: 'restura-sync-config';
  version: 1;
  kdf: { name: 'PBKDF2-SHA256'; iterations: number; salt: string };
}

/** Reads and validates the bucket's KDF params; `null` when absent. */
export async function readSyncKdf(
  client: S3Client,
  prefix: string,
  floor: KdfFloorOptions = {},
  signal?: AbortSignal
): Promise<SyncKdfParams | null> {
  const res = await client.getObject(`${normalizeSyncPrefix(prefix)}${SYNC_CONFIG_FILE}`, signal);
  if (!res) return null;
  let raw: Partial<SyncConfigFile>;
  try {
    raw = JSON.parse(new TextDecoder().decode(res.bytes)) as Partial<SyncConfigFile>;
  } catch {
    throw new S3Error('bad-response', `${SYNC_CONFIG_FILE} is not JSON.`);
  }
  if (
    raw.format !== 'restura-sync-config' ||
    raw.version !== 1 ||
    raw.kdf?.name !== 'PBKDF2-SHA256'
  ) {
    throw new S3Error('bad-response', `${SYNC_CONFIG_FILE} is not a Restura sync config.`);
  }
  // Hostile-bucket guard: refuse weak or malformed params before deriving.
  return assertKdfParamsSafe(raw.kdf, floor);
}

/** Returns the bucket's KDF params, creating them (If-None-Match: *) when absent. */
export async function ensureSyncKdf(
  client: S3Client,
  prefix: string,
  floor: KdfFloorOptions = {},
  signal?: AbortSignal
): Promise<SyncKdfParams> {
  const existing = await readSyncKdf(client, prefix, floor, signal);
  if (existing) return existing;
  const kdf = newKdfParams();
  const file: SyncConfigFile = {
    format: 'restura-sync-config',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', ...kdf },
  };
  try {
    await client.putObject(
      `${normalizeSyncPrefix(prefix)}${SYNC_CONFIG_FILE}`,
      new TextEncoder().encode(JSON.stringify(file, null, 2)),
      { ifNoneMatch: '*', contentType: 'application/json', ...(signal ? { signal } : {}) }
    );
    return kdf;
  } catch (error) {
    if (!isSyncConflictError(error)) throw error;
    const raced = await readSyncKdf(client, prefix, floor, signal);
    if (!raced) throw error;
    return raced;
  }
}
