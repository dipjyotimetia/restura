/**
 * Renderer entry point for bucket sync (ADR 0047, phase 4).
 *
 * Desktop: everything runs in main over IPC (`window.electron.s3Sync`); the
 * renderer never holds a secret after `bind`.
 * Web / self-host: the shared engine runs here over the Worker's narrow
 * `/api/sync/s3` route. Credentials and the passphrase live only in this
 * module's memory for the session (never Dexie, never localStorage, never
 * exported); the merge base lives in a dedicated Dexie database.
 *
 * The merge base is two-phase on both platforms: a sync returns a pending
 * base, the pulled collection is reconciled into `useCollectionStore`, and
 * only then is the base committed. A failed apply leaves the previous base,
 * so the next sync merges again instead of believing local is up to date.
 */
import { type SyncBase, syncCollection } from '@shared/sync/engine';
import { deriveSyncKeys, type SyncKeys } from '@shared/sync/engine-crypto';
import { reconcilePulledCollection } from '@shared/sync/engine-reconcile';
import type { SyncResolutions } from '@shared/sync/engine-types';
import {
  createS3Client,
  createWorkerS3Transport,
  ensureSyncKdf,
  probeConditionalWrites,
  resolveS3ObjectUrl,
  S3_SYNC_ROUTE,
  type S3Credentials,
  S3SyncProvider,
  type S3SyncWireRequest,
  type S3SyncWireResponse,
  s3ProviderLabel,
} from '@shared/sync/s3';
import type {
  S3SyncBindInput,
  S3SyncBindingInfo,
  S3SyncRunResult,
} from '@shared/sync/s3/ipc-types';
import { SyncChannelInUseError } from '@shared/sync/types';
import type { Collection } from '@shared/types';
import { getElectronAPI, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  clearSyncBase,
  deleteBindingInfo,
  loadBindingInfos,
  loadSyncBase,
  saveBindingInfo,
  saveSyncBase,
} from './syncBaseDb';

function rememberBinding(info: S3SyncBindingInfo): void {
  useSyncStore.getState().setBinding(info);
  if (!getElectronAPI()) void saveBindingInfo(info);
}

interface SessionSecrets {
  credentials: S3Credentials;
  passphrase?: string;
  keys?: SyncKeys;
}

/** Web only: session memory. Cleared on reload by design. */
const sessionSecrets = new Map<string, SessionSecrets>();

export function hasSessionCredentials(collectionId: string): boolean {
  return Boolean(getElectronAPI()) || sessionSecrets.has(collectionId);
}

/** S3 sync applies to app-stored collections; folder/git-backed ones sync through their own channel. */
export function assertCanBindToBucket(collectionId: string): void {
  if (useFileCollectionStore.getState().fileCollections[collectionId]) {
    throw new SyncChannelInUseError('folder');
  }
}

function unwrap<T>(res: { ok: true; result: T } | { ok: false; error: string }): T {
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

function toInfo(input: S3SyncBindInput): S3SyncBindingInfo {
  return {
    collectionId: input.collectionId,
    endpoint: input.endpoint,
    region: input.region,
    bucket: input.bucket,
    prefix: input.prefix,
    addressing: input.addressing,
    accessKeyId: input.accessKeyId,
    encrypt: input.encrypt,
  };
}

export async function bindCollectionToBucket(input: S3SyncBindInput): Promise<S3SyncBindingInfo> {
  assertCanBindToBucket(input.collectionId);
  const electron = getElectronAPI();
  let info: S3SyncBindingInfo;
  if (electron) {
    info = unwrap(await electron.s3Sync.bind(input));
  } else {
    // Validate early (bucket name, endpoint shape); the Worker re-validates.
    resolveS3ObjectUrl(input, '', { allowLocalhost: true, allowPrivateIPs: true });
    const credentials: S3Credentials = {
      accessKeyId: input.accessKeyId,
      secretAccessKey: input.secretAccessKey,
      ...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
    };
    // Refuse a provider that ignores conditional writes before anything is kept.
    await probeConditionalWrites(
      createS3Client({
        transport: createWorkerS3Transport({ location: input, credentials, post: postToWorker }),
      }),
      input.prefix,
      s3ProviderLabel(input.endpoint)
    );
    sessionSecrets.set(input.collectionId, {
      credentials,
      ...(input.encrypt && input.passphrase ? { passphrase: input.passphrase } : {}),
    });
    await clearSyncBase(input.collectionId);
    info = toInfo(input);
  }
  rememberBinding(info);
  return info;
}

/** Web: re-enter credentials after a reload (they are never persisted). */
export function unlockSessionCredentials(
  collectionId: string,
  credentials: S3Credentials,
  passphrase?: string
): void {
  sessionSecrets.set(collectionId, { credentials, ...(passphrase ? { passphrase } : {}) });
}

export async function unbindCollection(collectionId: string): Promise<void> {
  const electron = getElectronAPI();
  if (electron) unwrap(await electron.s3Sync.unbind(collectionId));
  sessionSecrets.delete(collectionId);
  pendingWeb.delete(collectionId);
  await clearSyncBase(collectionId);
  if (!electron) await deleteBindingInfo(collectionId);
  useSyncStore.getState().removeBinding(collectionId);
}

let sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Tests replace the backoff timer. */
export function __setSyncSleepForTests(next: (ms: number) => Promise<void>): void {
  sleep = next;
}

const MAX_THROTTLE_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 30_000;

/** `Retry-After` as seconds or an HTTP date; exponential fallback; capped. */
function retryDelayMs(header: string | null, attempt: number): number {
  const fallback = 500 * 2 ** attempt;
  if (!header) return Math.min(fallback, MAX_RETRY_AFTER_MS);
  const seconds = Number(header);
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Math.max(0, Date.parse(header) - Date.now()) || fallback;
  return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
}

async function postToWorker(
  body: S3SyncWireRequest,
  signal?: AbortSignal
): Promise<S3SyncWireResponse> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${workerBaseUrl()}${S3_SYNC_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...workerAuthHeaders() },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    if (response.status === 429 && attempt < MAX_THROTTLE_RETRIES) {
      await sleep(retryDelayMs(response.headers.get('retry-after'), attempt));
      continue;
    }
    const json = (await response.json()) as S3SyncWireResponse & { error?: string };
    if (!response.ok) throw new Error(json.error ?? 'The bucket request failed.');
    return json;
  }
}

interface PendingWebCommit {
  token: string;
  binding: S3SyncBindingInfo;
  base: SyncBase;
  etag: string;
  revision: number;
  lastSyncedAt: string;
}
/** Web: the new base waits here until the pulled collection is applied. */
const pendingWeb = new Map<string, PendingWebCommit>();

function newCommitToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function commitWeb(collectionId: string, token: string): Promise<void> {
  const pending = pendingWeb.get(collectionId);
  if (!pending || pending.token !== token) {
    throw new Error('This sync result is out of date; sync again.');
  }
  pendingWeb.delete(collectionId);
  await saveSyncBase(collectionId, pending.base);
  rememberBinding({
    ...pending.binding,
    lastSyncedAt: pending.lastSyncedAt,
    lastSyncedEtag: pending.etag,
    lastRevision: pending.revision,
  });
}

async function runWeb(
  binding: S3SyncBindingInfo,
  collection: Collection,
  resolutions?: SyncResolutions,
  adoptRemote?: boolean
): Promise<S3SyncRunResult> {
  const secrets = sessionSecrets.get(binding.collectionId);
  if (!secrets) throw new Error('Enter the bucket credentials for this session first.');
  const client = createS3Client({
    transport: createWorkerS3Transport({
      location: binding,
      credentials: secrets.credentials,
      post: postToWorker,
    }),
  });
  if (binding.encrypt && !secrets.keys) {
    if (!secrets.passphrase) throw new Error('Enter the sync passphrase first.');
    secrets.keys = await deriveSyncKeys(
      secrets.passphrase,
      await ensureSyncKdf(client, binding.prefix)
    );
    // Keep only the derived (non-extractable) keys in memory.
    delete secrets.passphrase;
  }
  const stored = await loadSyncBase(binding.collectionId);
  const result = await syncCollection({
    provider: new S3SyncProvider({
      client,
      prefix: binding.prefix,
      collectionId: binding.collectionId,
    }),
    binding: {
      collectionId: binding.collectionId,
      channel: 's3',
      location: `s3://${binding.bucket}/${binding.prefix}`,
      encrypt: binding.encrypt,
      ...(binding.lastSyncedEtag ? { lastSyncedEtag: binding.lastSyncedEtag } : {}),
    },
    collection,
    base: stored?.base ?? {},
    ...(binding.lastRevision !== undefined ? { lastRevision: binding.lastRevision } : {}),
    ...(secrets.keys ? { encryption: secrets.keys } : {}),
    ...(resolutions ? { resolutions } : {}),
    ...(adoptRemote ? { adoptRemote: true } : {}),
  });
  if (result.status === 'conflicts') return { status: 'conflicts', conflicts: result.conflicts };
  const lastSyncedAt = new Date().toISOString();
  const commitToken = newCommitToken();
  pendingWeb.set(binding.collectionId, {
    token: commitToken,
    binding,
    base: result.newBase,
    etag: result.etag,
    revision: result.revision,
    lastSyncedAt,
  });
  return {
    commitToken,
    status: 'synced',
    revision: result.revision,
    lastSyncedAt,
    redactedCount: result.redactedCount,
    ...(result.pulledCollection ? { pulledCollection: result.pulledCollection } : {}),
  };
}

/**
 * Reconciles a pulled collection into the local one (local ids kept, local
 * secrets and private variables re-injected where the remote slot is the
 * redacted blank) and writes it to `useCollectionStore`. Refuses when the
 * local collection changed since the sync read it, so an edit made during the
 * round trip is never overwritten.
 */
function applyPulledCollection(sent: Collection, pulled: Collection): void {
  const store = useCollectionStore.getState();
  const current = store.collections.find((c) => c.id === sent.id);
  if (!current) throw new Error('The collection was removed while it was syncing.');
  if (current !== sent) {
    throw new Error('The collection changed while it was syncing; sync again.');
  }
  const { id: _id, ...updates } = reconcilePulledCollection(current, pulled);
  store.updateCollection(sent.id, updates);
}

export interface SyncNowOptions {
  /** Pull flow: take the remote wholesale (used with an empty local collection). */
  adoptRemote?: boolean;
}

export async function syncNow(
  collection: Collection,
  resolutions?: SyncResolutions,
  options: SyncNowOptions = {}
): Promise<S3SyncRunResult> {
  const store = useSyncStore.getState();
  const binding = store.bindings[collection.id];
  if (!binding) throw new Error('This collection is not bound to a bucket.');
  store.setRuntime(collection.id, { busy: true });
  const electron = getElectronAPI();
  try {
    let result: S3SyncRunResult;
    if (electron) {
      result = unwrap(
        await electron.s3Sync.sync({
          collectionId: collection.id,
          collection,
          ...(resolutions ? { resolutions } : {}),
          ...(options.adoptRemote ? { adoptRemote: true } : {}),
        })
      );
    } else {
      result = await runWeb(binding, collection, resolutions, options.adoptRemote);
    }
    if (result.status === 'synced') {
      // Phase two: apply, then commit. A throw here keeps the previous base.
      if (result.pulledCollection) applyPulledCollection(collection, result.pulledCollection);
      if (electron) {
        unwrap(
          await electron.s3Sync.commit({
            collectionId: collection.id,
            commitToken: result.commitToken,
          })
        );
        useSyncStore.getState().setBinding({
          ...binding,
          lastSyncedAt: result.lastSyncedAt,
          lastRevision: result.revision,
        });
      } else {
        await commitWeb(collection.id, result.commitToken);
      }
    }
    useSyncStore
      .getState()
      .setRuntime(
        collection.id,
        result.status === 'conflicts'
          ? { busy: false, conflicts: result.conflicts }
          : { busy: false }
      );
    return result;
  } catch (error) {
    if (!electron) pendingWeb.delete(collection.id);
    useSyncStore.getState().setRuntime(collection.id, {
      busy: false,
      error: error instanceof Error ? error.message : 'Sync failed.',
    });
    throw error;
  }
}

/**
 * "Pull a collection from a bucket": create an empty local collection under
 * the remote collection id, bind it, and take the remote wholesale (nothing
 * local exists, so there is no root conflict). On failure the empty
 * collection and the binding are removed again.
 */
export async function pullCollectionFromBucket(input: S3SyncBindInput): Promise<S3SyncRunResult> {
  const collections = useCollectionStore.getState();
  if (collections.collections.some((c) => c.id === input.collectionId)) {
    throw new Error('A collection with this id already exists here; bind it instead.');
  }
  collections.addCollection({
    id: input.collectionId,
    name: 'Pulled from bucket',
    items: [],
  } as unknown as Collection);
  try {
    await bindCollectionToBucket(input);
    const empty = useCollectionStore
      .getState()
      .collections.find((c) => c.id === input.collectionId);
    if (!empty) throw new Error('The collection was removed while it was syncing.');
    const result = await syncNow(empty, undefined, { adoptRemote: true });
    if (result.status !== 'synced' || !result.pulledCollection) {
      throw new Error('Nothing to pull: the bucket holds no collection with this id.');
    }
    return result;
  } catch (error) {
    await unbindCollection(input.collectionId).catch(() => undefined);
    useCollectionStore.getState().removeCollection(input.collectionId);
    throw error;
  }
}

/** Loads bindings: from main on desktop, from the sync Dexie database on web. */
export async function hydrateSyncBindings(): Promise<void> {
  const electron = getElectronAPI();
  useSyncStore
    .getState()
    .replaceBindings(electron ? unwrap(await electron.s3Sync.list()) : await loadBindingInfos());
}
