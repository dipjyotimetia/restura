/**
 * Collection sync and sharing contracts (ADR 0047). Pure types plus small
 * error classes; providers (folder, git, share store, S3 bucket) implement
 * them in their own backend.
 */
import type { SecretRef } from '../secrets/secret-ref';

/** A credential the backend resolves itself; the renderer never sees plaintext. */
export type SyncCredentialRef = Extract<SecretRef, { kind: 'handle' }>;

/** Which channel a collection is bound to. One channel per collection. */
export type SyncChannel = 'folder' | 'git' | 's3' | 'share';

/** One stored object (an OpenCollection layout file, possibly encrypted). */
export interface SyncObjectMeta {
  /** Relative POSIX path inside the collection layout, e.g. `users/get-user.yaml`. */
  path: string;
  /** SHA-256 hex of the plaintext bytes; content address for blobs and change detection. */
  sha256: string;
  /** Size in bytes of the stored (possibly encrypted) object. */
  size: number;
  /** True when the stored bytes are an `EncryptedEnvelopeV1` (shared/sync/crypto.ts). */
  encrypted: boolean;
}

/** Remote manifest: the authoritative list of a collection's objects at one revision. */
export interface SyncManifest {
  format: 'restura-sync-manifest';
  version: 1;
  collectionId: string;
  /** Monotonic revision, incremented by every successful putManifest. */
  revision: number;
  updatedAt: string;
  /** Opaque writer id (random per install), never a user identity. */
  writer?: string;
  /** Present when objects are encrypted: how to derive/locate the key. No key material. */
  encryption?: {
    alg: 'A256GCM';
    kdf?: { name: 'PBKDF2-SHA256'; iterations: number; salt: string };
  };
  objects: SyncObjectMeta[];
}

/** A manifest as read from a provider, with the token needed for compare-and-swap. */
export interface RemoteRef<T = SyncManifest> {
  value: T;
  /** Provider version token (S3 ETag, file hash, git commit). Pass back as `ifMatch`. */
  etag: string;
}

export interface PutManifestOptions {
  /** CAS: write only if the remote still has this etag; `null` = only if absent. */
  ifMatch: string | null;
}

/**
 * Storage port for bring-your-own-storage sync. Implementations must make
 * `putManifest` an atomic compare-and-swap and reject with
 * {@link SyncConflictError} when `ifMatch` no longer matches.
 */
export interface CollectionSyncProvider {
  readonly channel: SyncChannel;
  /** `null` when the remote has no manifest yet. */
  getManifest(signal?: AbortSignal): Promise<RemoteRef | null>;
  getObject(path: string, signal?: AbortSignal): Promise<Uint8Array>;
  putObject(path: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  deleteObject(path: string, signal?: AbortSignal): Promise<void>;
  /** Resolves with the new etag. */
  putManifest(
    manifest: SyncManifest,
    options: PutManifestOptions,
    signal?: AbortSignal
  ): Promise<string>;
}

/** Where a share link's ciphertext lives. The key is never part of the target. */
export type ShareTarget =
  | { kind: 'hosted'; baseUrl: string }
  | { kind: 'self-host'; baseUrl: string }
  | { kind: 'file' };

/** Persisted binding of one collection to one sync channel. */
export interface SyncBinding {
  collectionId: string;
  channel: SyncChannel;
  /** Provider-specific location: folder path, git remote, bucket URL + prefix. */
  location: string;
  /** Desktop: keychain handle. Web: absent (session-only credential, never persisted). */
  credential?: SyncCredentialRef;
  encrypt: boolean;
  /** Etag of the manifest last synced; the 3-way merge base pointer. */
  lastSyncedEtag?: string;
  lastSyncedAt?: string;
}

/** The remote changed since `expected`; re-fetch, merge, retry. */
export class SyncConflictError extends Error {
  readonly expected: string | null;
  readonly actual: string | null;
  constructor(expected: string | null, actual: string | null, message?: string) {
    super(message ?? 'The remote changed since it was last read.');
    this.name = 'SyncConflictError';
    this.expected = expected;
    this.actual = actual;
  }
}

/** A collection is already bound to another channel (e.g. git-backed). */
export class SyncChannelInUseError extends Error {
  readonly existing: SyncChannel;
  constructor(existing: SyncChannel) {
    super(`This collection already syncs through ${existing}; unbind it first.`);
    this.name = 'SyncChannelInUseError';
    this.existing = existing;
  }
}

export function isSyncConflictError(error: unknown): error is SyncConflictError {
  return error instanceof SyncConflictError;
}
