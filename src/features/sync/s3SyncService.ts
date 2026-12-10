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
import {
  type ReconcileChoice,
  type ReconcileConflict,
  reconcilePulledCollection,
} from '@shared/sync/engine-reconcile';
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
import { readPersistedItem } from '@/lib/shared/persistence/hydrationGate';
import { getElectronAPI, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';
import {
  isCollectionSyncAllowed,
  subscribeCollectionSyncAllowed,
} from '@/store/lib/collectionSyncAllowed';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useFileCollectionStore } from '@/store/useFileCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { useSyncStore } from '@/store/useSyncStore';
import {
  clearBlankedNotice,
  clearSyncBase,
  deleteBindingInfo,
  loadBindingInfos,
  loadBlankedNotices,
  loadSyncBase,
  saveBindingInfo,
  saveBlankedNotice,
  saveSyncBase,
} from './syncBaseDb';

/**
 * Every entry point checks the opt-in setting and the kill-switch flag, not
 * only the UI (the Worker route and main enforce their own side as well).
 */
export function assertSyncAllowed(): void {
  if (!isCollectionSyncAllowed()) {
    throw new Error(
      'Collection sync is turned off. Turn it on in Settings → General → Collection sync & sharing.'
    );
  }
}

/** The user's Security settings, sent to desktop main (it cannot read them). */
function networkSettings() {
  const settings = useSettingsStore.getState().settings;
  return {
    allowLocalhost: settings.allowLocalhost !== false,
    allowPrivateIPs: settings.allowPrivateIPs === true,
  };
}

async function rememberBinding(info: S3SyncBindingInfo): Promise<void> {
  useSyncStore.getState().setBinding(info);
  if (!getElectronAPI()) await saveBindingInfo(info);
}

function sameLocation(a: S3SyncBindingInfo, b: S3SyncBindingInfo): boolean {
  return (
    a.endpoint === b.endpoint &&
    a.region === b.region &&
    a.bucket === b.bucket &&
    a.prefix === b.prefix &&
    a.addressing === b.addressing &&
    a.encrypt === b.encrypt
  );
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
  assertSyncAllowed();
  assertCanBindToBucket(input.collectionId);
  const electron = getElectronAPI();
  let info: S3SyncBindingInfo;
  if (electron) {
    info = unwrap(await electron.s3Sync.bind({ ...input, network: networkSettings() }));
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
    // Re-binding the same location (unlock after a reload, rotated keys) keeps
    // the rollback state and the merge base; a new location starts over.
    const previous =
      useSyncStore.getState().bindings[input.collectionId] ??
      (await loadBindingInfos()).find((b) => b.collectionId === input.collectionId);
    info = toInfo(input);
    if (previous && sameLocation(previous, info)) {
      if (previous.lastSyncedAt) info.lastSyncedAt = previous.lastSyncedAt;
      if (previous.lastSyncedEtag) info.lastSyncedEtag = previous.lastSyncedEtag;
      if (previous.lastRevision !== undefined) info.lastRevision = previous.lastRevision;
    } else {
      await clearSyncBase(input.collectionId);
    }
  }
  await rememberBinding(info);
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
  // Stop a running sync first, and drop a held apply, so nothing commits
  // (or re-creates the binding) after the unbind.
  cancelSync(collectionId);
  pendingApply.delete(collectionId);
  const electron = getElectronAPI();
  if (electron) unwrap(await electron.s3Sync.unbind(collectionId));
  sessionSecrets.delete(collectionId);
  pendingWeb.delete(collectionId);
  await clearSyncBase(collectionId);
  if (!electron) await deleteBindingInfo(collectionId);
  useSyncStore.getState().removeBinding(collectionId);
  await dismissBlankedSecretsNotice(collectionId).catch(logNoticeWriteFailure);
}

type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A backoff wait that a cancelled sync interrupts at once. */
const abortableSleep: Sleep = (ms, signal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

let sleep: Sleep = abortableSleep;

/** Tests replace the backoff timer. */
export function __setSyncSleepForTests(next: Sleep): void {
  sleep = next;
}

const MAX_THROTTLE_RETRIES = 3;
/** The Worker answers a full window (`Retry-After: 60`); wait it out, never longer. */
const MAX_RETRY_AFTER_MS = 60_000;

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
      await sleep(retryDelayMs(response.headers.get('retry-after'), attempt), signal);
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
  await rememberBinding({
    ...pending.binding,
    lastSyncedAt: pending.lastSyncedAt,
    lastSyncedEtag: pending.etag,
    lastRevision: pending.revision,
  });
}

async function runWeb(
  binding: S3SyncBindingInfo,
  collection: Collection,
  resolutions: SyncResolutions | undefined,
  adoptRemote: boolean | undefined,
  signal: AbortSignal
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
      await ensureSyncKdf(client, binding.prefix, signal)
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
    signal,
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

/** Phase two of a sync whose pull is waiting on a keep/take decision. */
interface PendingApply {
  sent: Collection;
  pulled: Collection;
  result: Extract<S3SyncRunResult, { status: 'synced' }>;
  binding: S3SyncBindingInfo;
}
const pendingApply = new Map<string, PendingApply>();

export type SyncNowResult =
  | S3SyncRunResult
  | { status: 'secret-conflicts'; conflicts: ReconcileConflict[] };

/**
 * Reconciles a pulled collection into the local one with the fail-closed rule
 * in `engine-reconcile` (untouched nodes stay local verbatim; a remotely
 * changed node that holds a local secret waits for a decision) and writes it
 * to `useCollectionStore`. Refuses when the local collection changed since the
 * sync read it, so an edit made during the round trip is never overwritten.
 * Returns the conflicts still waiting, without applying anything.
 */
async function applyPulledCollection(
  sent: Collection,
  pulled: Collection,
  choices: Record<string, ReconcileChoice> = {}
): Promise<ReconcileConflict[]> {
  const store = useCollectionStore.getState();
  const current = store.collections.find((c) => c.id === sent.id);
  if (!current) throw new Error('The collection was removed while it was syncing.');
  if (current !== sent) {
    throw new Error('The collection changed while it was syncing; sync again.');
  }
  const reconciled = reconcilePulledCollection(current, pulled, choices);
  if (reconciled.conflicts.length > 0) return reconciled.conflicts;
  const { id: _id, ...updates } = reconciled.collection;
  store.updateCollection(sent.id, updates);
  if (reconciled.blanked.length > 0) {
    useSyncStore.getState().addBlankedSecrets(sent.id, reconciled.blanked);
    // Persisted (web and desktop renderer) so the notice outlives a reload.
    // Best-effort: the collection is already applied, so a storage failure
    // must not skip the commit (the notice still shows for this session).
    await saveBlankedNotice(sent.id, useSyncStore.getState().blankedSecrets[sent.id] ?? []).catch(
      logNoticeWriteFailure
    );
  }
  return [];
}

async function commit(
  collectionId: string,
  binding: S3SyncBindingInfo,
  result: Extract<S3SyncRunResult, { status: 'synced' }>
): Promise<void> {
  // Unbound meanwhile: nothing to commit, and never re-add the binding.
  if (!useSyncStore.getState().bindings[collectionId]) return;
  const electron = getElectronAPI();
  if (electron) {
    unwrap(await electron.s3Sync.commit({ collectionId, commitToken: result.commitToken }));
    useSyncStore.getState().setBinding({
      ...binding,
      lastSyncedAt: result.lastSyncedAt,
      lastRevision: result.revision,
    });
  } else {
    await commitWeb(collectionId, result.commitToken);
  }
}

export interface SyncNowOptions {
  /** Pull flow: take the remote wholesale (used with an empty local collection). */
  adoptRemote?: boolean;
}

export async function syncNow(
  collection: Collection,
  resolutions?: SyncResolutions,
  options: SyncNowOptions = {}
): Promise<SyncNowResult> {
  assertSyncAllowed();
  watchSyncGate();
  const store = useSyncStore.getState();
  const binding = store.bindings[collection.id];
  if (!binding) throw new Error('This collection is not bound to a bucket.');
  store.setRuntime(collection.id, { busy: true });
  pendingApply.delete(collection.id);
  const electron = getElectronAPI();
  const controller = new AbortController();
  inFlight.set(collection.id, controller);
  try {
    let result: S3SyncRunResult;
    if (electron) {
      result = unwrap(
        await electron.s3Sync.sync({
          collectionId: collection.id,
          collection,
          ...(resolutions ? { resolutions } : {}),
          ...(options.adoptRemote ? { adoptRemote: true } : {}),
          network: networkSettings(),
        })
      );
    } else {
      result = await runWeb(
        binding,
        collection,
        resolutions,
        options.adoptRemote,
        controller.signal
      );
    }
    // Cancelled while the result was on its way: apply nothing.
    controller.signal.throwIfAborted();
    if (result.status === 'synced') {
      // Phase two: apply, then commit. A throw here keeps the previous base.
      if (result.pulledCollection) {
        const conflicts = await applyPulledCollection(collection, result.pulledCollection);
        if (conflicts.length > 0) {
          pendingApply.set(collection.id, {
            sent: collection,
            pulled: result.pulledCollection,
            result,
            binding,
          });
          useSyncStore
            .getState()
            .setRuntime(collection.id, { busy: false, secretConflicts: conflicts });
          return { status: 'secret-conflicts', conflicts };
        }
      }
      await commit(collection.id, binding, result);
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
  } catch (caught) {
    const error = controller.signal.aborted ? new Error(SYNC_CANCELLED) : caught;
    if (!electron) pendingWeb.delete(collection.id);
    useSyncStore.getState().setRuntime(collection.id, {
      busy: false,
      error: error instanceof Error ? error.message : 'Sync failed.',
    });
    throw error;
  } finally {
    if (inFlight.get(collection.id) === controller) inFlight.delete(collection.id);
  }
}

const SYNC_CANCELLED = 'Sync cancelled.';
/** The running syncNow per collection (web and desktop), for Cancel. */
const inFlight = new Map<string, AbortController>();

/**
 * Cancels the collection's in-flight sync: aborts the Worker requests and any
 * throttle backoff on web, and the main-process run on desktop. Nothing is
 * applied or committed; the next sync starts from the previous base.
 * Returns false when no sync is running.
 */
export function cancelSync(collectionId: string): boolean {
  const controller = inFlight.get(collectionId);
  if (!controller) return false;
  inFlight.delete(collectionId);
  controller.abort(new Error(SYNC_CANCELLED));
  const electron = getElectronAPI();
  if (electron) void electron.s3Sync.cancel(collectionId).catch(() => undefined);
  return true;
}

/** Cancels every running sync (the opt-in or the kill switch turned off). */
export function cancelAllSyncs(): void {
  for (const collectionId of [...inFlight.keys()]) cancelSync(collectionId);
}

let syncGateWatched = false;
/**
 * Turning the opt-in or the kill switch off cancels running syncs, on web and
 * self-host too (desktop main also cancels its runs when its gate closes).
 * Started by the first sync; stays for the page's lifetime.
 */
function watchSyncGate(): void {
  if (syncGateWatched) return;
  syncGateWatched = true;
  subscribeCollectionSyncAllowed((allowed) => {
    if (!allowed) cancelAllSyncs();
  });
}

/**
 * Finishes a sync held on secret-bearing conflicts: "local" keeps the local
 * item verbatim, "remote" takes the peer's version with its secret slots
 * blank. Then the pending base is committed.
 */
export async function resolveApplyConflicts(
  collectionId: string,
  choices: Record<string, ReconcileChoice>
): Promise<void> {
  assertSyncAllowed();
  const pending = pendingApply.get(collectionId);
  if (!pending) throw new Error('This sync result is out of date; sync again.');
  try {
    const remaining = await applyPulledCollection(pending.sent, pending.pulled, choices);
    if (remaining.length > 0) {
      useSyncStore.getState().setRuntime(collectionId, { busy: false, secretConflicts: remaining });
      return;
    }
    pendingApply.delete(collectionId);
    await commit(collectionId, pending.binding, pending.result);
    useSyncStore.getState().setRuntime(collectionId, { busy: false });
  } catch (error) {
    pendingApply.delete(collectionId);
    if (!getElectronAPI()) pendingWeb.delete(collectionId);
    useSyncStore.getState().setRuntime(collectionId, {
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
export async function pullCollectionFromBucket(input: S3SyncBindInput): Promise<SyncNowResult> {
  assertSyncAllowed();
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
      if (result.status === 'secret-conflicts') return result;
      throw new Error('Nothing to pull: the bucket holds no collection with this id.');
    }
    return result;
  } catch (error) {
    await unbindCollection(input.collectionId).catch(() => undefined);
    useCollectionStore.getState().removeCollection(input.collectionId);
    throw error;
  }
}

/**
 * Loads bindings (from main on desktop, from the sync Dexie database on web)
 * and the blanked-secret notices (the sync Dexie database on both). Never
 * unbinds anything: this window's collection list can be stale (another tab
 * or window may hold the collection), so bindings, bases and credential
 * handles go only through an explicit delete, Disconnect, or the confirmed
 * "Remove disconnected sync bindings" action.
 */
export async function hydrateSyncBindings(): Promise<void> {
  const electron = getElectronAPI();
  const store = useSyncStore.getState();
  store.replaceBindings(electron ? unwrap(await electron.s3Sync.list()) : await loadBindingInfos());
  store.mergeBlankedSecrets(await loadBlankedNotices());
  await dropOrphanedNotices();
}

function logNoticeWriteFailure(error: unknown): void {
  // The error's name only: never entries, labels or values.
  console.warn(
    `[sync] could not save the re-enter-secrets notice (${error instanceof Error ? error.name : 'unknown'})`
  );
}

function logCleanupFailure(error: unknown): void {
  console.warn(
    `[sync] could not unbind a deleted collection (${error instanceof Error ? error.name : 'unknown'})`
  );
}

/** Waits for the collection store's persisted state, when it has one. */
async function collectionsHydrated(): Promise<void> {
  const persistApi = (
    useCollectionStore as unknown as {
      persist?: { hasHydrated: () => boolean; onFinishHydration: (fn: () => void) => () => void };
    }
  ).persist;
  if (!persistApi || persistApi.hasHydrated()) return;
  await new Promise<void>((resolve) => {
    const stop = persistApi.onFinishHydration(() => {
      stop();
      resolve();
    });
  });
}

/**
 * Drops renderer-local notice rows whose collection is gone. Notices hold no
 * credentials, so a stale view costs at most a reminder. An empty collection
 * list is read as "not loaded" and removes nothing.
 */
async function dropOrphanedNotices(): Promise<void> {
  await collectionsHydrated();
  const collections = useCollectionStore.getState().collections;
  if (collections.length === 0) return;
  const present = new Set(collections.map((c) => c.id));
  for (const id of Object.keys(useSyncStore.getState().blankedSecrets)) {
    if (!present.has(id)) await dismissBlankedSecretsNotice(id).catch(logNoticeWriteFailure);
  }
}

/**
 * Removes a deleted collection's sync state: binding, merge base, notice and
 * session credentials (web) or main-owned handles (desktop). Called by the
 * collection delete flow (after the undo window closes, or at once when the
 * delete cannot be undone). The bucket's objects are never touched.
 */
export async function forgetDeletedCollection(collectionId: string): Promise<void> {
  await unbindCollection(collectionId).catch(logCleanupFailure);
}

type PersistedCollectionIdsReader = () => Promise<string[] | null>;

/** A fresh read of the persisted collections row (shared by every tab and window). */
export const readPersistedCollectionIds: PersistedCollectionIdsReader = async () => {
  try {
    // The collection store's own persist storage (Dexie): read without rehydrating.
    const persistApi = (
      useCollectionStore as unknown as {
        persist?: { getOptions: () => { name?: string; storage?: unknown } };
      }
    ).persist;
    const options = persistApi?.getOptions();
    if (!options?.storage || !options.name) return null;
    const row = await readPersistedItem(
      options.storage as Parameters<typeof readPersistedItem>[0],
      options.name
    );
    const collections = (row?.state as { collections?: Array<{ id?: unknown }> } | undefined)
      ?.collections;
    if (!Array.isArray(collections)) return null;
    return collections.map((c) => String(c.id));
  } catch {
    return null;
  }
};
let collectionIdsReader: PersistedCollectionIdsReader = readPersistedCollectionIds;

/** Tests replace the persisted-collections read; null restores the real one. */
export function __setPersistedCollectionIdsReaderForTests(
  next: PersistedCollectionIdsReader | null
): void {
  collectionIdsReader = next ?? readPersistedCollectionIds;
}

/**
 * Bindings whose collection exists neither in this window nor in the freshly
 * read persisted collections. An unreadable row yields none: never remove
 * credentials on a view that may be stale.
 */
/**
 * Bindings stored outside the in-memory store: main's list on desktop, the
 * Dexie bindings table on web. They exist even while sync is off or before the
 * store hydrates. A failed read adds nothing.
 */
async function readPersistedBindings(): Promise<S3SyncBindingInfo[]> {
  try {
    const electron = getElectronAPI();
    if (electron) return unwrap(await electron.s3Sync.list());
    return await loadBindingInfos();
  } catch {
    return [];
  }
}

export async function findDisconnectedBindings(): Promise<S3SyncBindingInfo[]> {
  const persisted = await collectionIdsReader();
  if (persisted === null) return [];
  const live = new Set([
    ...persisted,
    ...useCollectionStore.getState().collections.map((c) => c.id),
  ]);
  // In-memory bindings plus persisted ones (in memory wins for the same id).
  const all = new Map<string, S3SyncBindingInfo>();
  for (const binding of await readPersistedBindings()) all.set(binding.collectionId, binding);
  for (const binding of Object.values(useSyncStore.getState().bindings)) {
    all.set(binding.collectionId, binding);
  }
  return [...all.values()].filter((b) => !live.has(b.collectionId));
}

/**
 * Unbinds the confirmed ids that are still disconnected after another fresh
 * read (a collection may have come back meanwhile). Returns the ids removed.
 */
export async function removeDisconnectedBindings(collectionIds: string[]): Promise<string[]> {
  const still = new Set((await findDisconnectedBindings()).map((b) => b.collectionId));
  const removed: string[] = [];
  for (const id of collectionIds) {
    if (!still.has(id)) continue;
    await unbindCollection(id);
    removed.push(id);
  }
  return removed;
}

/** Dismisses the "re-enter secrets" notice for a collection, for good. */
export async function dismissBlankedSecretsNotice(collectionId: string): Promise<void> {
  useSyncStore.getState().dismissBlankedSecrets(collectionId);
  await clearBlankedNotice(collectionId);
}
