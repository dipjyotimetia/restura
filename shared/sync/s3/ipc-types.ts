/**
 * Renderer ↔ desktop main contract for bucket sync (ADR 0047, phase 4).
 * Secrets go in once (`bind`) and come back never: main stores the access
 * key, session token and passphrase as main-owned secret handles and resolves
 * them only when it signs a request.
 */
import type { Collection } from '../../types';
import type { SyncFileConflict, SyncResolutions } from '../engine-types';

type S3Addressing = 'path' | 'virtual';

export interface S3SyncBindInput {
  collectionId: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  addressing: S3Addressing;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  encrypt: boolean;
  /** Required when `encrypt`. Stored as a main-owned handle on desktop. */
  passphrase?: string;
}

/** A binding as the renderer may see it: no secret material, no handle ids. */
export interface S3SyncBindingInfo {
  collectionId: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  addressing: S3Addressing;
  accessKeyId: string;
  encrypt: boolean;
  lastSyncedAt?: string;
  lastSyncedEtag?: string;
  lastRevision?: number;
}

export type S3SyncRunResult =
  | {
      status: 'synced';
      revision: number;
      lastSyncedAt: string;
      redactedCount: number;
      pulledCollection?: Collection;
      /**
       * Two-phase base: the new merge base is held pending until the renderer
       * has applied `pulledCollection` and calls `commit` with this token.
       */
      commitToken: string;
    }
  | { status: 'conflicts'; conflicts: SyncFileConflict[] };

/** The user's Security settings; main cannot read the renderer's settings store. */
export interface S3SyncNetwork {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
}

export type S3SyncIpcResult<T> = { ok: true; result: T } | { ok: false; error: string };

export interface ElectronS3SyncAPI {
  bind(
    input: S3SyncBindInput & { network?: S3SyncNetwork }
  ): Promise<S3SyncIpcResult<S3SyncBindingInfo>>;
  list(): Promise<S3SyncIpcResult<S3SyncBindingInfo[]>>;
  sync(input: {
    collectionId: string;
    collection: Collection;
    resolutions?: SyncResolutions;
    /** Pull flow: take the remote wholesale (empty local collection). */
    adoptRemote?: boolean;
    network?: S3SyncNetwork;
  }): Promise<S3SyncIpcResult<S3SyncRunResult>>;
  commit(input: { collectionId: string; commitToken: string }): Promise<S3SyncIpcResult<true>>;
  unbind(collectionId: string): Promise<S3SyncIpcResult<true>>;
  /** Aborts the collection's in-flight sync; `false` when none was running. */
  cancel(collectionId: string): Promise<S3SyncIpcResult<boolean>>;
}
