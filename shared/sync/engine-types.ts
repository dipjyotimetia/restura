/**
 * Dependency-light types of the sync engine, importable by IPC and UI type
 * declarations without pulling the engine's OpenCollection imports.
 */
import type { StructuredMerge } from './structured-merge';

export interface SyncFileConflict {
  path: string;
  base?: string;
  local?: string;
  remote?: string;
  /**
   * SHA-256 of the remote file the conflict was computed against (`null` when
   * the remote deleted it). A resolution must echo it: when the remote moves
   * on, the resolution no longer applies and the conflict is raised again.
   */
  remoteSha256: string | null;
  /**
   * SHA-256 of the local file when the conflict was shown (`null` when local
   * deleted it). A resolution must echo it too, so an answer never overrides
   * a local edit made after the user saw the conflict.
   */
  localSha256: string | null;
  /** Present when both sides edited a YAML document; absent for edit-vs-delete. */
  structured?: StructuredMerge;
}

/** Final content for one conflicting path, bound to the remote version it answers. */
export interface SyncResolution {
  /** `null` deletes the file. */
  content: string | null;
  remoteSha256: string | null;
  localSha256: string | null;
}

export type SyncResolutions = Record<string, SyncResolution>;

/**
 * Thrown by a provider's `putObject` when a content-addressed object already
 * exists (S3 412 on `If-None-Match: *`). The engine then reads the existing
 * object back and checks it really holds the content its address claims.
 */
export class SyncBlobExistsError extends Error {
  readonly path: string;
  constructor(path: string) {
    super('The object already exists.');
    this.name = 'SyncBlobExistsError';
    this.path = path;
  }
}

export function isSyncBlobExistsError(error: unknown): error is SyncBlobExistsError {
  return error instanceof SyncBlobExistsError;
}

export type SyncIntegrityCode =
  'manifest' | 'index-auth' | 'hash-mismatch' | 'blob-mismatch' | 'revision' | 'resolution';

export class SyncIntegrityError extends Error {
  readonly code: SyncIntegrityCode;
  constructor(message: string, code: SyncIntegrityCode = 'manifest') {
    super(message);
    this.name = 'SyncIntegrityError';
    this.code = code;
  }
}
