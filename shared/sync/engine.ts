/**
 * Provider-agnostic collection sync engine (ADR 0047). One call does
 * prepare → pull → per-file 3-way merge → push with compare-and-swap:
 *
 * 1. `prepareCollectionForSync` (the only allowed pre-upload path) turns the
 *    local collection into OpenCollection layout files.
 * 2. The remote manifest is read; files whose hash differs from the last
 *    synced base are downloaded, verified against their hash and decrypted.
 * 3. Each file merges with `createStructuredMerge(base, local, remote)`.
 *    Unresolved conflicts return `{ status: 'conflicts' }`; nothing is written.
 *    A resolution is bound to the remote hash it answered, so a remote that
 *    moved on re-raises the conflict instead of being overwritten.
 * 4. New blobs are uploaded (content-addressed, immutable), then the manifest
 *    is written with `ifMatch`. A concurrent writer makes that CAS fail with
 *    `SyncConflictError`; the engine re-pulls, re-merges and retries.
 *
 * `newBase` is a PENDING base: callers persist it only after the local store
 * has applied `pulledCollection` (two-phase), so a failed apply re-pulls on
 * the next sync instead of pushing stale content over the peer's change.
 *
 * Encrypted layout: blob names are keyed HMACs, every blob is an AES-GCM
 * envelope whose AAD is its object key, and the plaintext object list (paths
 * and plaintext hashes) lives in an encrypted index that also carries the
 * collection id and revision (bound into its AAD), so an old manifest cannot
 * be replayed under a newer revision.
 *
 * Rollback guard: a remote revision lower than the last one this client saw,
 * the same revision under a different etag, or a manifest that vanished after
 * a successful sync, is refused.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import type { OpenCollection } from '../opencollection/schemas';
import { serializeOpenCollectionYAML } from '../opencollection/serializer';
import type { Collection } from '../types';
import { decryptEnvelope, encryptEnvelope, parseEnvelope, serializeEnvelope } from './crypto';
import { blobAddress, type SyncKeys, sameKdf, sha256Hex } from './engine-crypto';
import { isSafeLayoutPath, layoutFilesToCollection } from './engine-layout';
import {
  isSyncBlobExistsError,
  type SyncFileConflict,
  type SyncResolution,
  type SyncResolutions,
} from './engine-types';
import { prepareCollectionForSync } from './prepare-collection';
import { createStructuredMerge } from './structured-merge';
import {
  type CollectionSyncProvider,
  isSyncConflictError,
  type RemoteRef,
  type SyncBinding,
  SyncConflictError,
  type SyncManifest,
  type SyncObjectMeta,
} from './types';

export type { SyncFileConflict, SyncResolution, SyncResolutions };

/** Last synced content per layout path: the 3-way merge base. */
export type SyncBase = Record<string, { sha256: string; content: string }>;

/** Revisions are bounded so a hostile manifest cannot jump to "infinity". */
export const MAX_SYNC_REVISION = 2 ** 31;

export interface SyncCollectionInput {
  provider: CollectionSyncProvider;
  binding: SyncBinding;
  collection: Collection;
  base: SyncBase;
  /** Highest remote revision this client has committed (rollback guard). */
  lastRevision?: number;
  /** Present when the binding encrypts. */
  encryption?: SyncKeys;
  /** Answers to conflicts from an earlier call, each bound to the remote hash it saw. */
  resolutions?: SyncResolutions;
  /**
   * Joining device: take the remote wholesale (no merge with the placeholder
   * local collection, no push). Requires an existing remote.
   */
  adoptRemote?: boolean;
  /** Total CAS attempts. Default 3. */
  maxAttempts?: number;
  writer?: string;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface SyncSuccess {
  status: 'synced';
  /** Pending: persist only after `pulledCollection` (if any) is applied locally. */
  newBase: SyncBase;
  etag: string;
  revision: number;
  /** Set when the merged result differs from the local collection: apply it locally. */
  pulledCollection?: Collection;
  uploaded: number;
  downloaded: number;
  redactedCount: number;
}

export interface SyncConflicts {
  status: 'conflicts';
  conflicts: SyncFileConflict[];
  remoteEtag: string | null;
  remoteRevision: number;
}

export type SyncResult = SyncSuccess | SyncConflicts;

export class SyncRollbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncRollbackError';
  }
}

export type SyncIntegrityCode =
  | 'manifest'
  | 'index-auth'
  | 'hash-mismatch'
  | 'blob-mismatch'
  | 'revision'
  | 'resolution';

export class SyncIntegrityError extends Error {
  readonly code: SyncIntegrityCode;
  constructor(message: string, code: SyncIntegrityCode = 'manifest') {
    super(message);
    this.name = 'SyncIntegrityError';
    this.code = code;
  }
}

export class SyncEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncEncryptionError';
  }
}

/** Manifest entry name of the encrypted object list. */
export const ENCRYPTED_INDEX_PATH = '.restura-index';
const MAX_FILES = 10_000;

interface IndexEntry {
  path: string;
  sha256: string;
  blob: string;
  size: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });

export async function syncCollection(input: SyncCollectionInput): Promise<SyncResult> {
  const prepared = prepareCollectionForSync(input.collection);
  const local = new Map(Object.entries(prepared.files));
  const maxAttempts = input.maxAttempts ?? 3;
  /** Blobs this call already wrote: never re-uploaded across CAS retries. */
  const uploadedBlobs = new Set<string>();
  let lastConflict: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    input.signal?.throwIfAborted();
    const remote = await input.provider.getManifest(input.signal);
    guardRollback(input, remote);
    const remoteIndex: Map<string, IndexEntry> = remote
      ? await readIndex(input, remote.value)
      : new Map();

    // Remote text per path: reuse the base when the hash is unchanged.
    const remoteFiles = new Map<string, string>();
    let downloaded = 0;
    for (const [path, entry] of remoteIndex) {
      const known = Object.hasOwn(input.base, path) ? input.base[path] : undefined;
      if (known && known.sha256 === entry.sha256) {
        remoteFiles.set(path, known.content);
      } else {
        remoteFiles.set(path, await fetchFile(input, entry));
        downloaded++;
      }
    }

    let merged: Map<string, string>;
    if (input.adoptRemote) {
      if (!remote) throw new SyncIntegrityError('There is no collection at this bucket location.');
      merged = new Map(remoteFiles);
    } else {
      const result = mergeFiles(input.base, local, remoteFiles, remoteIndex);
      merged = result.merged;
      for (const conflict of result.conflicts) {
        conflict.localSha256 =
          conflict.local === undefined
            ? null
            : await sha256Hex(new TextEncoder().encode(conflict.local));
      }
      if (result.conflicts.length > 0) {
        const answers = applicableResolutions(result.conflicts, input.resolutions);
        if (!answers) {
          return {
            status: 'conflicts',
            conflicts: result.conflicts,
            remoteEtag: remote?.etag ?? null,
            remoteRevision: remote?.value.revision ?? 0,
          };
        }
        for (const [path, content] of answers) {
          if (content === null) merged.delete(path);
          else merged.set(path, content);
        }
        // Hand-edited answers bypassed prepareCollectionForSync: run them
        // through it (parse → always-on redaction → layout) so a secret
        // typed into the merge editor never reaches the bucket or the base.
        if ([...answers.values()].some((content) => content !== null)) {
          let clean: Record<string, string>;
          try {
            clean = prepareCollectionForSync(
              layoutFilesToCollection(Object.fromEntries(merged), input.binding.collectionId)
            ).files;
          } catch (error) {
            // A hand-edited answer the layout reader accepts but the collection
            // parser cannot read (e.g. a mapping with no `info`) throws a raw
            // TypeError deep in the parser. Report it as the bad resolution it is.
            if (error instanceof SyncIntegrityError) throw error;
            const edited = [...answers]
              .filter(([, content]) => content !== null)
              .map(([path]) => path);
            throw new SyncIntegrityError(
              `The resolved content for ${edited.join(', ')} is not a valid collection file.`,
              'resolution'
            );
          }
          for (const [path, content] of answers) {
            if (content === null) continue;
            const redacted = clean[path];
            if (redacted === undefined) {
              throw new SyncIntegrityError(
                `The resolved content for ${path} is not a valid collection file.`,
                'resolution'
              );
            }
            merged.set(path, redacted);
          }
        }
      }
    }

    const newBase: SyncBase = Object.create(null) as SyncBase;
    for (const [path, content] of merged) {
      newBase[path] = { sha256: await sha256Hex(encoder.encode(content)), content };
    }
    const mergedRecord = Object.fromEntries(merged);
    const pulledCollection = sameFiles(merged, local)
      ? undefined
      : layoutFilesToCollection(mergedRecord, input.binding.collectionId);
    const done = (etag: string, revision: number, uploaded: number): SyncSuccess => ({
      status: 'synced',
      newBase,
      etag,
      revision,
      ...(pulledCollection ? { pulledCollection } : {}),
      uploaded,
      downloaded,
      redactedCount: prepared.redactedCount,
    });

    if (remote && sameFiles(merged, remoteFiles)) {
      return done(remote.etag, remote.value.revision, 0);
    }

    try {
      const { manifest, uploaded } = await pushFiles(
        input,
        newBase,
        remoteIndex,
        remote,
        uploadedBlobs
      );
      const etag = await input.provider.putManifest(
        manifest,
        { ifMatch: remote?.etag ?? null },
        input.signal
      );
      return done(etag, manifest.revision, uploaded);
    } catch (error) {
      if (!isSyncConflictError(error)) throw error;
      lastConflict = error;
    }
  }
  throw lastConflict instanceof SyncConflictError
    ? lastConflict
    : new SyncConflictError(null, null, 'The remote kept changing; try again.');
}

/** Every conflict needs an answer bound to the remote hash it still has; else none apply. */
function applicableResolutions(
  conflicts: SyncFileConflict[],
  resolutions: SyncResolutions | undefined
): Map<string, string | null> | null {
  if (!resolutions) return null;
  const out = new Map<string, string | null>();
  for (const conflict of conflicts) {
    const answer: SyncResolution | undefined = Object.hasOwn(resolutions, conflict.path)
      ? resolutions[conflict.path]
      : undefined;
    if (
      !answer ||
      answer.remoteSha256 !== conflict.remoteSha256 ||
      answer.localSha256 !== conflict.localSha256
    ) {
      return null;
    }
    out.set(conflict.path, answer.content);
  }
  return out;
}

function guardRollback(input: SyncCollectionInput, remote: RemoteRef | null) {
  if (!remote) {
    if (input.binding.lastSyncedEtag || (input.lastRevision ?? 0) > 0) {
      throw new SyncRollbackError(
        'The remote collection disappeared since the last sync. Refusing to overwrite it; check the bucket.'
      );
    }
    return;
  }
  const { revision } = remote.value;
  if (!Number.isInteger(revision) || revision < 1 || revision > MAX_SYNC_REVISION) {
    throw new SyncIntegrityError('The remote manifest has an invalid revision.', 'revision');
  }
  const last = input.lastRevision;
  if (last !== undefined && revision < last) {
    throw new SyncRollbackError(
      `The remote collection went back to revision ${revision} (last seen ${last}). Refusing a rollback.`
    );
  }
  if (
    last !== undefined &&
    revision === last &&
    input.binding.lastSyncedEtag &&
    remote.etag !== input.binding.lastSyncedEtag
  ) {
    throw new SyncRollbackError(
      `The remote collection was replaced at revision ${revision} without a new revision. Refusing it; check the bucket.`
    );
  }
}

function blobAad(collectionId: string, blob: string) {
  return encoder.encode(`collections/${collectionId}/blobs/${blob}`);
}

function indexAad(collectionId: string, revision: number, blob: string) {
  return encoder.encode(`collections/${collectionId}/index/${revision}/blobs/${blob}`);
}

async function readStored(input: SyncCollectionInput, blob: string): Promise<Uint8Array> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(blob)) throw new SyncIntegrityError('Invalid blob address.');
  return input.provider.getObject(`blobs/${blob}`, input.signal);
}

async function readBlob(
  input: SyncCollectionInput,
  blob: string,
  aad?: Uint8Array<ArrayBuffer>
): Promise<Uint8Array> {
  const bytes = await readStored(input, blob);
  if (!input.encryption) return bytes;
  const envelope = parseEnvelope(decoder.decode(bytes));
  return decryptEnvelope(
    input.encryption.enc,
    envelope,
    aad ?? blobAad(input.binding.collectionId, blob)
  );
}

interface EncryptedIndex {
  format: 'restura-sync-index';
  version: 1;
  collectionId: string;
  revision: number;
  objects: IndexEntry[];
}

async function readIndex(
  input: SyncCollectionInput,
  manifest: SyncManifest
): Promise<Map<string, IndexEntry>> {
  if (manifest.collectionId !== input.binding.collectionId) {
    throw new SyncIntegrityError('The remote manifest belongs to a different collection.');
  }
  let entries: IndexEntry[];
  if (manifest.encryption) {
    if (!input.encryption) {
      throw new SyncEncryptionError('This bucket collection is encrypted. Enter its passphrase.');
    }
    if (!manifest.encryption.kdf || !sameKdf(input.encryption.kdf, manifest.encryption.kdf)) {
      throw new SyncEncryptionError(
        'The bucket uses different encryption settings than this passphrase was derived for.'
      );
    }
    const pointer = manifest.objects.find((o) => o.path === ENCRYPTED_INDEX_PATH);
    if (!pointer || manifest.objects.length !== 1) {
      throw new SyncIntegrityError('Encrypted manifest has no object index.');
    }
    let plain: Uint8Array;
    try {
      plain = await readBlob(
        input,
        pointer.sha256,
        indexAad(input.binding.collectionId, manifest.revision, pointer.sha256)
      );
    } catch (error) {
      if (error instanceof SyncIntegrityError) throw error;
      throw new SyncIntegrityError(
        'Could not decrypt the object index: wrong passphrase, or the manifest was replayed or modified.',
        'index-auth'
      );
    }
    const raw = JSON.parse(decoder.decode(plain)) as Partial<EncryptedIndex>;
    if (raw.format !== 'restura-sync-index' || !Array.isArray(raw.objects)) {
      throw new SyncIntegrityError('Encrypted object index is malformed.', 'index-auth');
    }
    if (raw.collectionId !== manifest.collectionId || raw.revision !== manifest.revision) {
      throw new SyncIntegrityError(
        'The encrypted index does not match the manifest revision (replayed manifest).',
        'index-auth'
      );
    }
    entries = raw.objects;
  } else {
    if (input.encryption) {
      throw new SyncEncryptionError(
        'The bucket collection is not encrypted, but this binding expects encryption.'
      );
    }
    entries = manifest.objects.map((o) => ({ ...o, blob: o.sha256 }));
  }
  if (entries.length > MAX_FILES) throw new SyncIntegrityError('Too many files in the manifest.');
  const index = new Map<string, IndexEntry>();
  for (const entry of entries) {
    if (
      !entry ||
      !isSafeLayoutPath(entry.path) ||
      typeof entry.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      typeof entry.blob !== 'string' ||
      index.has(entry.path)
    ) {
      throw new SyncIntegrityError('The remote manifest has an invalid entry.');
    }
    index.set(entry.path, entry);
  }
  return index;
}

async function fetchFile(input: SyncCollectionInput, entry: IndexEntry): Promise<string> {
  const plain = await readBlob(input, entry.blob);
  if ((await sha256Hex(plain)) !== entry.sha256) {
    throw new SyncIntegrityError(
      `The remote copy of ${entry.path} does not match its hash.`,
      'hash-mismatch'
    );
  }
  try {
    return decoder.decode(plain);
  } catch {
    throw new SyncIntegrityError(`The remote copy of ${entry.path} is not UTF-8 text.`);
  }
}

function parseYaml(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  return load(text, { schema: JSON_SCHEMA });
}

function mergeFiles(
  base: SyncBase,
  local: Map<string, string>,
  remote: Map<string, string>,
  remoteIndex: Map<string, IndexEntry>
): { merged: Map<string, string>; conflicts: SyncFileConflict[] } {
  const merged = new Map<string, string>();
  const conflicts: SyncFileConflict[] = [];
  const baseOf = (path: string) => (Object.hasOwn(base, path) ? base[path]?.content : undefined);
  // Local emission order first so the layout stays stable.
  const ordered = [...local.keys()];
  const rest = new Set<string>([...Object.keys(base), ...remote.keys()]);
  for (const path of [...rest].filter((p) => !local.has(p)).sort()) ordered.push(path);
  for (const path of ordered) {
    const b = baseOf(path);
    const l = local.get(path);
    const r = remote.get(path);
    const remoteSha256 = remoteIndex.get(path)?.sha256 ?? null;
    let result: string | undefined;
    if (l === r) result = l;
    else if (l === b) result = r;
    else if (r === b) result = l;
    else if (l === undefined || r === undefined) {
      conflicts.push({ path, ...defined(b, l, r), remoteSha256, localSha256: null });
      continue;
    } else {
      const structured = createStructuredMerge(parseYaml(b), parseYaml(l), parseYaml(r));
      if (structured.conflicts.length > 0) {
        conflicts.push({ path, ...defined(b, l, r), remoteSha256, localSha256: null, structured });
        continue;
      }
      result = serializeOpenCollectionYAML(structured.result as OpenCollection);
    }
    if (result !== undefined) merged.set(path, result);
  }
  return { merged, conflicts };
}

function defined(base: string | undefined, local: string | undefined, remote: string | undefined) {
  return {
    ...(base !== undefined ? { base } : {}),
    ...(local !== undefined ? { local } : {}),
    ...(remote !== undefined ? { remote } : {}),
  };
}

function sameFiles(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** An existing object answered our `If-None-Match: *`: check it holds this content. */
async function verifyExistingBlob(
  input: SyncCollectionInput,
  blob: string,
  aad: Uint8Array<ArrayBuffer>
): Promise<void> {
  let ok = false;
  try {
    const plain = await readBlob(input, blob, aad);
    ok = (await blobAddress(input.encryption, plain)) === blob;
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new SyncIntegrityError(
      'An object in the bucket does not match its content address. Someone wrote to the bucket outside Restura.',
      'blob-mismatch'
    );
  }
}

async function putBlob(
  input: SyncCollectionInput,
  plaintext: Uint8Array<ArrayBuffer>,
  known: Set<string>,
  uploadedBlobs: Set<string>,
  aadFor: (blob: string) => Uint8Array<ArrayBuffer>
): Promise<{ blob: string; size: number; uploaded: boolean }> {
  const blob = await blobAddress(input.encryption, plaintext);
  let stored: Uint8Array = plaintext;
  if (input.encryption) {
    const envelope = await encryptEnvelope(input.encryption.enc, plaintext, aadFor(blob));
    stored = encoder.encode(serializeEnvelope(envelope));
  }
  if (known.has(blob) || uploadedBlobs.has(blob)) {
    return { blob, size: stored.length, uploaded: false };
  }
  try {
    await input.provider.putObject(`blobs/${blob}`, stored, input.signal);
  } catch (error) {
    if (!isSyncBlobExistsError(error)) throw error;
    await verifyExistingBlob(input, blob, aadFor(blob));
  }
  uploadedBlobs.add(blob);
  return { blob, size: stored.length, uploaded: true };
}

async function pushFiles(
  input: SyncCollectionInput,
  newBase: SyncBase,
  remoteIndex: Map<string, IndexEntry>,
  remote: RemoteRef | null,
  uploadedBlobs: Set<string>
): Promise<{ manifest: SyncManifest; uploaded: number }> {
  const known = new Set([...remoteIndex.values()].map((e) => e.blob));
  const collectionId = input.binding.collectionId;
  const revision = (remote?.value.revision ?? 0) + 1;
  if (revision > MAX_SYNC_REVISION) {
    throw new SyncIntegrityError('The collection reached the maximum revision.', 'revision');
  }
  let uploaded = 0;
  const entries: IndexEntry[] = [];
  for (const [path, { sha256, content }] of Object.entries(newBase)) {
    const put = await putBlob(input, encoder.encode(content), known, uploadedBlobs, (blob) =>
      blobAad(collectionId, blob)
    );
    if (put.uploaded) uploaded++;
    entries.push({ path, sha256, blob: put.blob, size: put.size });
  }
  const base = {
    format: 'restura-sync-manifest' as const,
    version: 1 as const,
    collectionId,
    revision,
    updatedAt: (input.now?.() ?? new Date()).toISOString(),
    ...(input.writer ? { writer: input.writer } : {}),
  };
  if (!input.encryption) {
    const objects: SyncObjectMeta[] = entries.map(({ path, sha256, size }) => ({
      path,
      sha256,
      size,
      encrypted: false,
    }));
    return { manifest: { ...base, objects }, uploaded };
  }
  const index: EncryptedIndex = {
    format: 'restura-sync-index',
    version: 1,
    collectionId,
    revision,
    objects: entries,
  };
  const put = await putBlob(
    input,
    encoder.encode(JSON.stringify(index)),
    known,
    uploadedBlobs,
    (blob) => indexAad(collectionId, revision, blob)
  );
  if (put.uploaded) uploaded++;
  return {
    manifest: {
      ...base,
      encryption: {
        alg: 'A256GCM',
        kdf: { name: 'PBKDF2-SHA256', ...input.encryption.kdf },
      },
      // `sha256` holds the index's keyed address, never a plaintext hash.
      objects: [{ path: ENCRYPTED_INDEX_PATH, sha256: put.blob, size: put.size, encrypted: true }],
    },
    uploaded,
  };
}

export interface PullRemoteInput {
  provider: CollectionSyncProvider;
  collectionId: string;
  encryption?: SyncKeys;
  signal?: AbortSignal;
}

/**
 * Read-only pull (CLI `restura run s3://…`): every file of the current
 * revision, hash-verified and decrypted. Never writes to the provider.
 */
export async function pullRemoteFiles(
  input: PullRemoteInput
): Promise<{ files: Record<string, string>; revision: number; etag: string } | null> {
  const remote = await input.provider.getManifest(input.signal);
  if (!remote) return null;
  const syncInput: SyncCollectionInput = {
    provider: input.provider,
    binding: {
      collectionId: input.collectionId,
      channel: input.provider.channel,
      location: '',
      encrypt: Boolean(input.encryption),
    },
    collection: { id: input.collectionId, name: '', items: [] },
    base: {},
    ...(input.encryption ? { encryption: input.encryption } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };
  guardRollback(syncInput, remote);
  const index = await readIndex(syncInput, remote.value);
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [path, entry] of index) files[path] = await fetchFile(syncInput, entry);
  return { files, revision: remote.value.revision, etag: remote.etag };
}
