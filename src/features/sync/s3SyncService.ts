/**
 * Renderer entry point for bucket sync (ADR 0047, phase 4).
 *
 * Desktop: everything runs in main over IPC (`window.electron.s3Sync`); the
 * renderer never holds a secret after `bind`.
 * Web / self-host: the shared engine runs here over the Worker's narrow
 * `/api/sync/s3` route. Credentials and the passphrase live only in this
 * module's memory for the session (never Dexie, never localStorage, never
 * exported); the merge base lives in a dedicated Dexie database.
 */
import { syncCollection } from '@shared/sync/engine';
import { deriveSyncKeys, type SyncKeys } from '@shared/sync/engine-crypto';
import {
  createS3Client,
  createWorkerS3Transport,
  ensureSyncKdf,
  resolveS3ObjectUrl,
  S3_SYNC_ROUTE,
  type S3Credentials,
  S3SyncProvider,
  type S3SyncWireRequest,
  type S3SyncWireResponse,
} from '@shared/sync/s3';
import type {
  S3SyncBindInput,
  S3SyncBindingInfo,
  S3SyncRunResult,
} from '@shared/sync/s3/ipc-types';
import { SyncChannelInUseError } from '@shared/sync/types';
import type { Collection } from '@shared/types';
import { getElectronAPI, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';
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
    sessionSecrets.set(input.collectionId, {
      credentials: {
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
        ...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
      },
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
  await clearSyncBase(collectionId);
  if (!electron) await deleteBindingInfo(collectionId);
  useSyncStore.getState().removeBinding(collectionId);
}

async function postToWorker(
  body: S3SyncWireRequest,
  signal?: AbortSignal
): Promise<S3SyncWireResponse> {
  const response = await fetch(`${workerBaseUrl()}${S3_SYNC_ROUTE}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...workerAuthHeaders() },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const json = (await response.json()) as S3SyncWireResponse & { error?: string };
  if (!response.ok) throw new Error(json.error ?? 'The bucket request failed.');
  return json;
}

async function runWeb(
  binding: S3SyncBindingInfo,
  collection: Collection,
  resolutions?: Record<string, string | null>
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
    ...(resolutions ? { decide: async () => resolutions } : {}),
  });
  if (result.status === 'conflicts') return { status: 'conflicts', conflicts: result.conflicts };
  const lastSyncedAt = new Date().toISOString();
  await saveSyncBase(binding.collectionId, result.newBase);
  rememberBinding({
    ...binding,
    lastSyncedAt,
    lastSyncedEtag: result.etag,
    lastRevision: result.revision,
  });
  return {
    status: 'synced',
    revision: result.revision,
    lastSyncedAt,
    redactedCount: result.redactedCount,
    ...(result.pulledCollection ? { pulledCollection: result.pulledCollection } : {}),
  };
}

export async function syncNow(
  collection: Collection,
  resolutions?: Record<string, string | null>
): Promise<S3SyncRunResult> {
  const store = useSyncStore.getState();
  const binding = store.bindings[collection.id];
  if (!binding) throw new Error('This collection is not bound to a bucket.');
  store.setRuntime(collection.id, { busy: true });
  try {
    const electron = getElectronAPI();
    let result: S3SyncRunResult;
    if (electron) {
      result = unwrap(
        await electron.s3Sync.sync({
          collectionId: collection.id,
          collection,
          ...(resolutions ? { resolutions } : {}),
        })
      );
      if (result.status === 'synced') {
        store.setBinding({
          ...binding,
          lastSyncedAt: result.lastSyncedAt,
          lastRevision: result.revision,
        });
      }
    } else {
      result = await runWeb(binding, collection, resolutions);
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
    useSyncStore.getState().setRuntime(collection.id, {
      busy: false,
      error: error instanceof Error ? error.message : 'Sync failed.',
    });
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
