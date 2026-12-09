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
 * 4. New blobs are uploaded (content-addressed, immutable), then the manifest
 *    is written with `ifMatch`. A concurrent writer makes that CAS fail with
 *    `SyncConflictError`; the engine re-pulls, re-merges and retries.
 *
 * Encrypted layout: blob names are keyed HMACs, every blob is an AES-GCM
 * envelope whose AAD is its object key, and the plaintext object list (paths
 * and plaintext hashes) lives in an encrypted index blob. The visible manifest
 * holds only the revision, KDF params and the index's opaque address.
 *
 * Rollback guard: a remote revision lower than the last one this client saw,
 * or a manifest that vanished after a successful sync, is refused.
 */
import { JSON_SCHEMA, load } from 'js-yaml';
import type { OpenCollection } from '../opencollection/schemas';
import { serializeOpenCollectionYAML } from '../opencollection/serializer';
import type { Collection } from '../types';
import { decryptEnvelope, encryptEnvelope, parseEnvelope, serializeEnvelope } from './crypto';
import { blobAddress, type SyncKeys, sameKdf, sha256Hex } from './engine-crypto';
import { isSafeLayoutPath, layoutFilesToCollection } from './engine-layout';
import { prepareCollectionForSync } from './prepare-collection';
import { createStructuredMerge, type StructuredMerge } from './structured-merge';
import {
  type CollectionSyncProvider,
  isSyncConflictError,
  type RemoteRef,
  type SyncBinding,
  SyncConflictError,
  type SyncManifest,
  type SyncObjectMeta,
} from './types';

/** Last synced content per layout path: the 3-way merge base. */
export type SyncBase = Record<string, { sha256: string; content: string }>;

export interface SyncFileConflict {
  path: string;
  base?: string;
  local?: string;
  remote?: string;
  /** Present when both sides edited a YAML document; absent for edit-vs-delete. */
  structured?: StructuredMerge;
}

/** Final content per conflicting path; `null` deletes the file. */
export type SyncResolutions = Record<string, string | null>;

export interface SyncCollectionInput {
  provider: CollectionSyncProvider;
  binding: SyncBinding;
  collection: Collection;
  base: SyncBase;
  /** Highest remote revision this client has seen (rollback guard). */
  lastRevision?: number;
  /** Present when the binding encrypts. */
  encryption?: SyncKeys;
  /**
   * Asked once per attempt when files conflict. Return content for every
   * conflicting path to continue, or `undefined` to stop with the conflicts.
   */
  decide?: (conflicts: SyncFileConflict[]) => Promise<SyncResolutions | undefined>;
  /** Total CAS attempts. Default 3. */
  maxAttempts?: number;
  writer?: string;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface SyncSuccess {
  status: 'synced';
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

export class SyncIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncIntegrityError';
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
  const local = prepared.files;
  const maxAttempts = input.maxAttempts ?? 3;
  let lastConflict: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    input.signal?.throwIfAborted();
    const remote = await input.provider.getManifest(input.signal);
    guardRollback(input, remote);
    const remoteIndex = remote ? await readIndex(input, remote.value) : new Map();

    // Remote text per path: reuse the base when the hash is unchanged.
    const remoteFiles: Record<string, string> = {};
    let downloaded = 0;
    for (const [path, entry] of remoteIndex) {
      const known = input.base[path];
      if (known && known.sha256 === entry.sha256) {
        remoteFiles[path] = known.content;
      } else {
        remoteFiles[path] = await fetchFile(input, entry);
        downloaded++;
      }
    }

    const { merged, conflicts } = mergeFiles(input.base, local, remoteFiles);
    if (conflicts.length > 0) {
      const resolutions = input.decide ? await input.decide(conflicts) : undefined;
      if (!resolutions || conflicts.some((c) => !(c.path in resolutions))) {
        return {
          status: 'conflicts',
          conflicts,
          remoteEtag: remote?.etag ?? null,
          remoteRevision: remote?.value.revision ?? 0,
        };
      }
      for (const conflict of conflicts) {
        const content = resolutions[conflict.path];
        if (content === null || content === undefined) delete merged[conflict.path];
        else merged[conflict.path] = content;
      }
    }

    const newBase: SyncBase = {};
    for (const [path, content] of Object.entries(merged)) {
      newBase[path] = { sha256: await sha256Hex(encoder.encode(content)), content };
    }
    const pulledCollection = sameFiles(merged, local)
      ? undefined
      : layoutFilesToCollection(merged, input.binding.collectionId);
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
      const { manifest, uploaded } = await pushFiles(input, newBase, remoteIndex, remote);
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

function guardRollback(input: SyncCollectionInput, remote: RemoteRef | null) {
  if (!remote) {
    if (input.binding.lastSyncedEtag || (input.lastRevision ?? 0) > 0) {
      throw new SyncRollbackError(
        'The remote collection disappeared since the last sync. Refusing to overwrite it; check the bucket.'
      );
    }
    return;
  }
  if (input.lastRevision !== undefined && remote.value.revision < input.lastRevision) {
    throw new SyncRollbackError(
      `The remote collection went back to revision ${remote.value.revision} (last seen ${input.lastRevision}). Refusing a rollback.`
    );
  }
}

function aadFor(collectionId: string, blob: string) {
  return encoder.encode(`collections/${collectionId}/blobs/${blob}`);
}

async function readBlob(input: SyncCollectionInput, blob: string): Promise<Uint8Array> {
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(blob)) throw new SyncIntegrityError('Invalid blob address.');
  const bytes = await input.provider.getObject(`blobs/${blob}`, input.signal);
  if (!input.encryption) return bytes;
  const envelope = parseEnvelope(decoder.decode(bytes));
  return decryptEnvelope(input.encryption.enc, envelope, aadFor(input.binding.collectionId, blob));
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
    const raw = JSON.parse(decoder.decode(await readBlob(input, pointer.sha256))) as {
      format?: unknown;
      objects?: unknown;
    };
    if (raw.format !== 'restura-sync-index' || !Array.isArray(raw.objects)) {
      throw new SyncIntegrityError('Encrypted object index is malformed.');
    }
    entries = raw.objects as IndexEntry[];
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
    throw new SyncIntegrityError(`The remote copy of ${entry.path} does not match its hash.`);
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
  local: Record<string, string>,
  remote: Record<string, string>
): { merged: Record<string, string>; conflicts: SyncFileConflict[] } {
  const merged: Record<string, string> = {};
  const conflicts: SyncFileConflict[] = [];
  const paths = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  // Keep local emission order first so the layout stays stable.
  const ordered = [...Object.keys(local), ...[...paths].filter((p) => !(p in local)).sort()];
  for (const path of ordered) {
    const b = base[path]?.content;
    const l = local[path];
    const r = remote[path];
    let result: string | undefined;
    if (l === r) result = l;
    else if (l === b) result = r;
    else if (r === b) result = l;
    else if (l === undefined || r === undefined) {
      conflicts.push({ path, ...defined({ base: b, local: l, remote: r }) });
      continue;
    } else {
      const structured = createStructuredMerge(parseYaml(b), parseYaml(l), parseYaml(r));
      if (structured.conflicts.length > 0) {
        conflicts.push({ path, ...defined({ base: b, local: l, remote: r }), structured });
        continue;
      }
      result = serializeOpenCollectionYAML(structured.result as OpenCollection);
    }
    if (result !== undefined) merged[path] = result;
  }
  return { merged, conflicts };
}

function defined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function sameFiles(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => b[k] === a[k]);
}

async function putBlob(
  input: SyncCollectionInput,
  plaintext: Uint8Array<ArrayBuffer>,
  known: Set<string>
): Promise<{ blob: string; size: number; uploaded: boolean }> {
  const blob = await blobAddress(input.encryption, plaintext);
  let stored: Uint8Array = plaintext;
  if (input.encryption) {
    const envelope = await encryptEnvelope(
      input.encryption.enc,
      plaintext,
      aadFor(input.binding.collectionId, blob)
    );
    stored = encoder.encode(serializeEnvelope(envelope));
  }
  if (known.has(blob)) return { blob, size: stored.length, uploaded: false };
  await input.provider.putObject(`blobs/${blob}`, stored, input.signal);
  known.add(blob);
  return { blob, size: stored.length, uploaded: true };
}

async function pushFiles(
  input: SyncCollectionInput,
  newBase: SyncBase,
  remoteIndex: Map<string, IndexEntry>,
  remote: RemoteRef | null
): Promise<{ manifest: SyncManifest; uploaded: number }> {
  const known = new Set([...remoteIndex.values()].map((e) => e.blob));
  let uploaded = 0;
  const entries: IndexEntry[] = [];
  for (const [path, { sha256, content }] of Object.entries(newBase)) {
    const put = await putBlob(input, encoder.encode(content), known);
    if (put.uploaded) uploaded++;
    entries.push({ path, sha256, blob: put.blob, size: put.size });
  }
  const base = {
    format: 'restura-sync-manifest' as const,
    version: 1 as const,
    collectionId: input.binding.collectionId,
    revision: (remote?.value.revision ?? 0) + 1,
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
  const index = encoder.encode(
    JSON.stringify({ format: 'restura-sync-index', version: 1, objects: entries })
  );
  const put = await putBlob(input, index, known);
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
  const index = await readIndex(syncInput, remote.value);
  const files: Record<string, string> = {};
  for (const [path, entry] of index) files[path] = await fetchFile(syncInput, entry);
  return { files, revision: remote.value.revision, etag: remote.etag };
}
