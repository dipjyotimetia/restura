/**
 * Folder sync for file-backed collections (ADR 0047, phase 1): conflict-copy
 * detection, base snapshots and per-file 3-way merges. Bound to the collection
 * manager's watcher state through `bindFolderSyncHost`.
 *
 * Never silently lose or overwrite either side:
 * - The base snapshot is the version the renderer last loaded from disk. It
 *   advances on load and on enable (clean renderer) only, never on a save, so
 *   it stays a true common ancestor of local and incoming.
 * - Auto-apply only high-confidence copies (Dropbox/Nextcloud "conflicted
 *   copy", Syncthing ".sync-conflict-") with a trustworthy base, when the
 *   change is one-sided or the structured merge combined both sides cleanly.
 *   Everything else goes to the resolver. A copy found by the first scan
 *   always goes to the resolver.
 * - Whatever is overwritten (the original and the copy) is archived to
 *   userData/sync-conflicts first.
 * - The dirty-renderer merge happens in memory: nothing unsaved is written.
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { GitConflictResolution, GitMergeConflictDetail } from '@shared/git-types';
import { internalToOC } from '@shared/opencollection/from-internal';
import { collectionToLayoutFiles } from '@shared/opencollection/layout';
import { serializeOpenCollectionMergeFile } from '@shared/opencollection/merge-file';
import {
  type LoadCollectionDirectoryOptions,
  loadCollectionDirectory,
} from '@shared/opencollection/node/fs-reader';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { createLogger } from '@shared/runtime/logger';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { classifySyncPath, type SyncProvider } from '@shared/sync/conflict-copies';
import type { Collection } from '@shared/types';
import { app, ipcMain, type WebContents } from 'electron';
import { z } from 'zod';
import { EVENT, IPC } from '../../shared/channels';
import { createValidatedEventHandler, FilePathSchema } from '../ipc/ipc-validators';
import { getAllowedRootForPath, isPathRealSafe } from './file-operations';
import {
  mergeSyncedFile,
  parseSyncDocument,
  resolveSyncedContent,
  type SyncedFileMerge,
} from './folder-sync';
import {
  addToManifest,
  archive,
  assertNoSymlinkBetween,
  exists,
  isSafeRelative,
  readOrNull,
  waitForStableFile,
} from './folder-sync-fs';
import { createSyncBaseStore, type SyncBaseStore, sha256Hex } from './sync-base-store';

const log = createLogger('collections');

export interface FolderSyncHost {
  watcherKey(directoryPath: string): string;
  selfWriteStates: Map<
    string,
    { active: boolean; expected: Map<string, string | null>; queued: unknown[] }
  >;
  resolveManagedFile(directoryPath: string, relativePath: string): string | null;
  sendFileChange(
    dirKey: string,
    payload: {
      type: 'modified' | 'added' | 'deleted';
      filePath: string;
      directoryPath: string;
      lastModified?: number;
    }
  ): void;
  ownersOf(dirKey: string): Map<number, WebContents> | undefined;
  /** Durable manifest file list (never the loaded set). */
  manifestFiles(directoryPath: string): Promise<string[]>;
  isRegistered(directoryPath: string): boolean;
}

let host: FolderSyncHost;
export function bindFolderSyncHost(next: FolderSyncHost): void {
  host = next;
}

export const SetFolderSyncSchema = z.tuple([FilePathSchema, z.boolean(), z.boolean().optional()]);
export const ResolveSyncConflictSchema = z.tuple([
  FilePathSchema,
  z.discriminatedUnion('kind', [
    z.object({
      conflictId: z.string().min(1).max(128),
      kind: z.literal('content'),
      content: z.string().max(5_000_000),
    }),
    z.object({
      conflictId: z.string().min(1).max(128),
      kind: z.literal('choice'),
      choice: z.enum(['base', 'local', 'incoming', 'delete']),
    }),
    z.object({ conflictId: z.string().min(1).max(128), kind: z.literal('keep-both') }),
  ]),
]);
const MergeExternalSchema = z.tuple([
  z.object({ id: z.string(), name: z.string(), items: z.array(z.unknown()) }).passthrough(),
  FilePathSchema,
]);

type SyncResolution = GitConflictResolution | { conflictId: string; kind: 'keep-both' };

/** Folder-sync IPC. Every handler requires the calling renderer to own the directory. */
export function registerFolderSyncIPC(): void {
  const owns = (directoryPath: string, senderId: number) =>
    host.isRegistered(directoryPath) &&
    host.ownersOf(host.watcherKey(directoryPath))?.has(senderId) === true;
  const denied = { success: false as const, error: 'Access denied' };
  ipcMain.handle(
    IPC.collection.setFolderSync,
    createValidatedEventHandler(
      IPC.collection.setFolderSync,
      SetFolderSyncSchema,
      async ([directoryPath, enabled, clean], event) =>
        setFolderSync(directoryPath, enabled, clean === true, event.sender.id)
    )
  );
  ipcMain.handle(
    IPC.collection.mergeExternal,
    createValidatedEventHandler(
      IPC.collection.mergeExternal,
      MergeExternalSchema,
      async ([collection, directoryPath], event) =>
        owns(directoryPath, event.sender.id)
          ? mergeExternalChanges(collection as unknown as Collection, directoryPath)
          : denied
    )
  );
  ipcMain.handle(
    IPC.collection.resolveSyncConflict,
    createValidatedEventHandler(
      IPC.collection.resolveSyncConflict,
      ResolveSyncConflictSchema,
      async ([directoryPath, resolution], event) =>
        owns(directoryPath, event.sender.id)
          ? resolveSyncConflict(directoryPath, resolution)
          : denied
    )
  );
}

const HIGH_CONFIDENCE: ReadonlySet<SyncProvider> = new Set(['dropbox', 'nextcloud', 'syncthing']);

const folderSyncDirs = new Set<string>();
/**
 * What this renderer last loaded or saved, per file: the base for merging its
 * unsaved edits (mergeExternal). Separate from the conflict-copy sync base,
 * which a save must not advance. In memory; falls back to the sync base.
 */
const selfSnapshots = new Map<string, Map<string, { sha256: string; document?: unknown }>>();
/** Files the last gated load read as collection content, per directory. */
const loadedWithGate = new Map<string, Set<string>>();
let baseStore: SyncBaseStore | null = null;

function getBaseStore(): SyncBaseStore {
  baseStore ??= createSyncBaseStore({
    // userData, never the synced folder: snapshots must not sync themselves.
    rootDir: path.join(app.getPath('userData'), 'sync-base'),
    parse: parseSyncDocument,
  });
  return baseStore;
}

interface PendingSyncConflict {
  dirKey: string;
  directoryPath: string;
  copyPath: string;
  /** sha256 of the original and the copy when the conflict was raised. */
  localSha: string;
  incomingSha: string;
  detail: GitMergeConflictDetail;
}
const pendingSyncConflicts = new Map<string, PendingSyncConflict>();

export function isFolderSyncOn(dirKey: string): boolean {
  return folderSyncDirs.has(dirKey);
}

/** Collection closed: drop its base snapshot. */
export async function forgetFolderSyncBase(dirKey: string): Promise<void> {
  loadedWithGate.delete(dirKey);
  selfSnapshots.delete(dirKey);
  if (baseStore) await baseStore.forget(dirKey);
}

/** Watchers released (window gone): stop syncing, keep the base snapshot. */
export function disableFolderSync(dirKey: string): void {
  folderSyncDirs.delete(dirKey);
  dropSyncConflicts(dirKey);
}

export function clearFolderSync(): void {
  folderSyncDirs.clear();
  pendingSyncConflicts.clear();
  loadedWithGate.clear();
  selfSnapshots.clear();
  baseStore = null;
}

function toRelative(directoryPath: string, filePath: string): string {
  return path.relative(directoryPath, filePath).split(path.sep).join('/');
}

async function withRootFile(directoryPath: string, relativePaths: string[]): Promise<string[]> {
  const out = new Set(relativePaths.filter(isSafeRelative));
  for (const root of ['opencollection.yml', 'opencollection.yaml']) {
    if (await exists(path.join(directoryPath, root))) out.add(root);
  }
  return [...out];
}

/** Files Restura owns: the durable manifest plus what the last gated load read. */
async function managedSet(dirKey: string, directoryPath: string): Promise<Set<string>> {
  const files = (await host.manifestFiles(directoryPath)).filter(isSafeRelative);
  return new Set([...files, ...(loadedWithGate.get(dirKey) ?? [])]);
}

interface CopyInfo {
  originalPath: string;
  highConfidence: boolean;
}

/**
 * A provider conflict copy we may act on, or null when the path is an ordinary
 * file: managed by Restura, without an existing original, or a low-confidence
 * name (iCloud " N", OneDrive "-HOST") next to an original Restura does not own.
 */
async function asConflictCopy(
  dirKey: string,
  directoryPath: string,
  relativePath: string
): Promise<CopyInfo | null> {
  const classified = classifySyncPath(relativePath);
  if (classified.kind !== 'conflict-copy') return null;
  const managed = await managedSet(dirKey, directoryPath);
  if (managed.has(relativePath)) return null;
  const original = host.resolveManagedFile(directoryPath, classified.originalPath);
  if (!original || !(await exists(original))) return null;
  const highConfidence = HIGH_CONFIDENCE.has(classified.provider);
  if (!highConfidence && !managed.has(classified.originalPath)) return null;
  return { originalPath: classified.originalPath, highConfidence };
}

/** fs-reader options for a load: skip conflict copies only while the gate is on. */
export function folderSyncLoadOptions(directoryPath: string): LoadCollectionDirectoryOptions {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return {};
  return {
    // Low-confidence look-alikes (iCloud " N", OneDrive "-HOST") stay visible.
    skipFile: async (relativePath) =>
      (await asConflictCopy(dirKey, directoryPath, relativePath))?.highConfidence === true,
  };
}

/** After a load: the renderer now mirrors disk, so the base advances to it. */
export async function onCollectionLoaded(
  directoryPath: string,
  managedFiles: string[]
): Promise<void> {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return;
  loadedWithGate.set(dirKey, new Set(managedFiles.filter(isSafeRelative)));
  const files = await withRootFile(directoryPath, managedFiles);
  selfSnapshots.delete(dirKey);
  await recordSelf(directoryPath, files);
  await recordBase(directoryPath, files);
}

/**
 * `written` maps a file to the sha256 this renderer wrote (save fingerprints):
 * a file whose disk hash no longer matches changed externally since, so it is
 * not recorded as our own.
 */
async function recordSelf(
  directoryPath: string,
  relativePaths: string[],
  removed: string[] = [],
  written: Record<string, string> = {}
): Promise<void> {
  const dirKey = host.watcherKey(directoryPath);
  const map = selfSnapshots.get(dirKey) ?? new Map();
  selfSnapshots.set(dirKey, map);
  for (const relativePath of relativePaths) {
    const raw = await readOrNull(path.join(directoryPath, relativePath));
    const expected = written[relativePath];
    if (raw !== null && expected !== undefined && sha256Hex(raw) !== expected) continue;
    if (raw === null) map.delete(relativePath);
    else
      map.set(relativePath, {
        sha256: sha256Hex(raw),
        document: parseSyncDocument(relativePath, raw),
      });
  }
  for (const relativePath of removed) map.delete(relativePath);
}

/**
 * Before a save overwrites the folder: archive whatever changed there
 * externally. Throws when a copy cannot be archived, so the caller aborts the
 * save instead of destroying the only copy of that edit.
 */
export async function beforeCollectionSave(directoryPath: string): Promise<void> {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return;
  const store = getBaseStore();
  const files = await withRootFile(directoryPath, await host.manifestFiles(directoryPath));
  for (const relativePath of files) {
    const disk = await readOrNull(path.join(directoryPath, relativePath));
    if (disk === null) continue;
    const known =
      selfSnapshots.get(dirKey)?.get(relativePath) ?? (await store.get(dirKey, relativePath));
    if (known && known.sha256 !== sha256Hex(disk)) {
      await archive(dirKey, relativePath, disk);
    }
  }
}

/** After a save: this renderer's own write is not an external change. */
export async function onCollectionSaved(
  directoryPath: string,
  fingerprints: Record<string, string>,
  removed: string[]
): Promise<void> {
  if (!folderSyncDirs.has(host.watcherKey(directoryPath))) return;
  const files = await withRootFile(directoryPath, Object.keys(fingerprints));
  await recordSelf(directoryPath, files, removed, fingerprints);
}

async function recordBase(directoryPath: string, relativePaths: string[]): Promise<void> {
  const files: Record<string, string | null> = {};
  for (const relativePath of relativePaths) {
    files[relativePath] = await readOrNull(path.join(directoryPath, relativePath));
  }
  try {
    await getBaseStore().record(host.watcherKey(directoryPath), files);
  } catch (error) {
    log.warn('folder sync: base snapshot not recorded', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Write (or delete) one existing collection file the way the save path does. */
async function writeSyncedFile(
  dirKey: string,
  directoryPath: string,
  relativePath: string,
  content: string | null
): Promise<void> {
  const target = host.resolveManagedFile(directoryPath, relativePath);
  const trustedRoot = getAllowedRootForPath(directoryPath);
  if (!target || !trustedRoot) throw new Error(`Refusing to write ${relativePath}`);
  await assertNoSymlinkBetween(trustedRoot, target);
  const state = host.selfWriteStates.get(dirKey) ?? {
    active: false,
    expected: new Map<string, string | null>(),
    queued: [],
  };
  host.selfWriteStates.set(dirKey, state);
  if (content === null) {
    state.expected.set(target, null);
    await fsp.rm(target, { force: true });
    return;
  }
  state.expected.set(target, sha256Hex(content));
  const temp = `${target}.restura-${process.pid}-${Date.now()}.tmp`;
  await fsp.writeFile(temp, content, { encoding: 'utf8', flag: 'wx' });
  await fsp.rename(temp, target);
}

/** Remove a provider copy; the watcher sees the unlink as Restura's own. */
async function removeCopy(dirKey: string, copyPath: string): Promise<void> {
  host.selfWriteStates.get(dirKey)?.expected.set(copyPath, null);
  await fsp.rm(copyPath, { force: true });
}

function syncConflictDetail(input: {
  id: string;
  relativePath: string;
  copyRelativePath: string;
  merge: SyncedFileMerge;
  baseDocument: unknown;
  local: string;
  incoming: string;
}): GitMergeConflictDetail {
  const { merge, baseDocument } = input;
  const structured = merge.status === 'conflict';
  return {
    id: input.id,
    path: input.relativePath,
    relatedPaths: [input.copyRelativePath],
    status: 'both-modified',
    kind: 'text',
    ...(structured ? { openCollectionKind: merge.kind } : {}),
    strategy: structured ? 'structured' : 'choice-only',
    base:
      structured && baseDocument !== undefined
        ? { present: true, content: serializeOpenCollectionMergeFile(baseDocument) }
        : { present: false },
    local: { present: true, content: input.local },
    incoming: { present: true, content: input.incoming },
    ...(structured ? { proposedContent: merge.proposedContent, structured: merge.structured } : {}),
  };
}

function conflictsFor(dirKey: string): GitMergeConflictDetail[] {
  return [...pendingSyncConflicts.values()]
    .filter((pending) => pending.dirKey === dirKey)
    .map((pending) => pending.detail);
}

function emitSyncConflicts(dirKey: string, directoryPath: string): void {
  const owners = host.ownersOf(dirKey);
  if (!owners) return;
  const payload = { directoryPath, conflicts: conflictsFor(dirKey) };
  for (const wc of owners.values()) {
    if (!wc.isDestroyed()) wc.send(EVENT.collectionSyncConflicts, payload);
  }
}

function dropSyncConflicts(dirKey: string): void {
  for (const [id, pending] of pendingSyncConflicts) {
    if (pending.dirKey === dirKey) pendingSyncConflicts.delete(id);
  }
}

/** One-sided or truly combined change from a trusted base, else null (resolver). */
function autoMergeContent(
  base: { sha256: string; document?: unknown },
  originalPath: string,
  local: string,
  incoming: string
): string | null {
  const localSha = sha256Hex(local);
  const incomingSha = sha256Hex(incoming);
  if (incomingSha === base.sha256) return local; // the copy holds no change
  const merge = mergeSyncedFile({ path: originalPath, base: base.document, local, incoming });
  if (merge.status !== 'clean' || merge.content === null) return null;
  // Local unchanged since base: take incoming (redacted by the merge).
  if (localSha === base.sha256) return merge.content;
  // Both changed: only a merge that really combined both sides is applied.
  return merge.content !== local ? merge.content : null;
}

async function reconcileConflictCopy(
  dirKey: string,
  directoryPath: string,
  copyPath: string,
  info: CopyInfo,
  fromScan: boolean
): Promise<void> {
  const copyRelativePath = toRelative(directoryPath, copyPath);
  const originalPath = host.resolveManagedFile(directoryPath, info.originalPath);
  if (!originalPath) return;
  const [local, incoming] = await Promise.all([readOrNull(originalPath), readOrNull(copyPath)]);
  if (local === null || incoming === null) return;
  if (local === incoming) {
    await archive(dirKey, copyRelativePath, incoming);
    await removeCopy(dirKey, copyPath);
    return;
  }
  const base = await getBaseStore().get(dirKey, info.originalPath);
  const trusted = !fromScan && info.highConfidence && base?.document !== undefined;
  const merged =
    trusted && base ? autoMergeContent(base, info.originalPath, local, incoming) : null;
  if (merged !== null) {
    if (merged !== local) {
      await archive(dirKey, info.originalPath, local);
      await writeSyncedFile(dirKey, directoryPath, info.originalPath, merged);
      host.sendFileChange(dirKey, {
        type: 'modified',
        filePath: originalPath,
        directoryPath,
        lastModified: Date.now(),
      });
    }
    await archive(dirKey, copyRelativePath, incoming);
    await removeCopy(dirKey, copyPath);
    return;
  }
  const id = `sync-${sha256Hex(`${dirKey}\0${copyRelativePath}`).slice(0, 24)}`;
  pendingSyncConflicts.set(id, {
    dirKey,
    directoryPath,
    copyPath,
    localSha: sha256Hex(local),
    incomingSha: sha256Hex(incoming),
    detail: syncConflictDetail({
      id,
      relativePath: info.originalPath,
      copyRelativePath,
      merge: mergeSyncedFile({
        path: info.originalPath,
        base: base?.document,
        local,
        incoming,
      }),
      baseDocument: base?.document,
      local,
      incoming,
    }),
  });
  emitSyncConflicts(dirKey, directoryPath);
}

/** True when the event was a sync-client artefact and has been fully handled. */
export async function handleFolderSyncEvent(
  dirKey: string,
  directoryPath: string,
  event: { type: 'change' | 'add' | 'unlink'; filePath: string }
): Promise<boolean> {
  const relativePath = toRelative(directoryPath, event.filePath);
  const classified = classifySyncPath(relativePath);
  if (classified.kind === 'normal') return false;
  // Placeholders and partial transfers are ignored until the real file lands.
  if (classified.kind !== 'conflict-copy') return true;
  if (event.type === 'unlink') {
    let dropped = false;
    for (const [id, pending] of pendingSyncConflicts) {
      if (pending.copyPath === event.filePath) {
        pendingSyncConflicts.delete(id);
        dropped = true;
      }
    }
    if (dropped) emitSyncConflicts(dirKey, directoryPath);
    return dropped;
  }
  const info = await asConflictCopy(dirKey, directoryPath, relativePath);
  if (!info) return false;
  try {
    await reconcileConflictCopy(dirKey, directoryPath, event.filePath, info, false);
  } catch (error) {
    log.warn('folder sync: conflict copy not reconciled', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return true;
}

async function scanForConflictCopies(dirKey: string, directoryPath: string): Promise<number> {
  let entries: string[] = [];
  let found = 0;
  try {
    entries = await fsp.readdir(directoryPath, { recursive: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const relativePath = entry.split(path.sep).join('/');
    if (relativePath.split('/').some((segment) => segment.startsWith('.'))) continue;
    const info = await asConflictCopy(dirKey, directoryPath, relativePath);
    if (!info) continue;
    const copyPath = path.join(directoryPath, entry);
    if (!(await waitForStableFile(copyPath))) continue;
    // A copy that predates this session has no trustworthy base: resolver only.
    await reconcileConflictCopy(dirKey, directoryPath, copyPath, info, true);
    found += 1;
  }
  return found;
}

export async function setFolderSync(
  directoryPath: string,
  enabled: boolean,
  rendererClean: boolean,
  senderId: number
): Promise<{ success: boolean; error?: string; copiesFound?: number }> {
  const dirKey = host.watcherKey(directoryPath);
  if (!host.isRegistered(directoryPath) || !host.ownersOf(dirKey)?.has(senderId)) {
    return { success: false, error: 'Access denied' };
  }
  if (!enabled) {
    disableFolderSync(dirKey);
    loadedWithGate.delete(dirKey);
    return { success: true };
  }
  try {
    if (folderSyncDirs.has(dirKey)) return { success: true };
    folderSyncDirs.add(dirKey);
    const managed = await withRootFile(directoryPath, await host.manifestFiles(directoryPath));
    if (rendererClean) {
      // The renderer mirrors disk: disk is the base (fixes a base stale from a past session).
      await recordBase(directoryPath, managed);
      await recordSelf(directoryPath, managed);
    } else {
      // Unsaved edits: keep the base, and hand files that changed on disk since
      // it to the renderer's dirty path (in-memory merge or keep/load dialog).
      const missing: string[] = [];
      for (const relativePath of managed) {
        const base = await getBaseStore().get(dirKey, relativePath);
        if (!base) {
          missing.push(relativePath);
          continue;
        }
        const filePath = path.join(directoryPath, relativePath);
        const disk = await readOrNull(filePath);
        if (disk === null || sha256Hex(disk) !== base.sha256) {
          const type = disk === null ? 'deleted' : 'modified';
          host.sendFileChange(dirKey, { type, filePath, directoryPath });
        }
      }
      await recordBase(directoryPath, missing);
    }
    const copiesFound = await scanForConflictCopies(dirKey, directoryPath);
    return { success: true, copiesFound };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type MergeExternalResult =
  | {
      success: true;
      status: 'unchanged' | 'merged' | 'conflicts';
      collection?: unknown;
      conflictPaths?: string[];
    }
  | { success: false; error: string };

/**
 * Unsaved renderer edits + external changes on disk, merged per file against
 * the base in memory. Nothing is written to the collection: the merged
 * collection goes back to the renderer, which stays dirty until the user saves.
 */
export async function mergeExternalChanges(
  collection: Collection,
  directoryPath: string
): Promise<MergeExternalResult> {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return { success: false, error: 'Folder sync is off' };
  if (!(await isPathRealSafe(directoryPath))) {
    return { success: false, error: 'Access denied: Path is outside allowed directories' };
  }
  let scratch: string | null = null;
  try {
    const localFiles = collectionToLayoutFiles(internalToOC(redactCollectionSecrets(collection)));
    // A real gated walk, not just what is known: a teammate's new request file is a change.
    const walked = await loadCollectionDirectory(
      directoryPath,
      folderSyncLoadOptions(directoryPath)
    );
    const onDisk = await withRootFile(directoryPath, [
      ...new Set([...(await managedSet(dirKey, directoryPath)), ...walked.managedFiles]),
    ]);
    if (onDisk.includes('opencollection.yaml') && !onDisk.includes('opencollection.yml')) {
      const root = localFiles['opencollection.yml'];
      if (root !== undefined) {
        delete localFiles['opencollection.yml'];
        localFiles['opencollection.yaml'] = root;
      }
    }
    const store = getBaseStore();
    const merged: Record<string, string> = {};
    const conflictPaths: string[] = [];
    let externalChange = false;
    for (const relativePath of new Set([...Object.keys(localFiles), ...onDisk])) {
      if (!isSafeRelative(relativePath) || classifySyncPath(relativePath).kind !== 'normal') {
        continue;
      }
      const local = localFiles[relativePath] ?? null;
      const disk = await readOrNull(path.join(directoryPath, relativePath));
      const base =
        selfSnapshots.get(dirKey)?.get(relativePath) ?? (await store.get(dirKey, relativePath));
      if (disk !== null ? base?.sha256 !== sha256Hex(disk) : base !== undefined) {
        externalChange = true;
      }
      if (local === disk) {
        if (local !== null) merged[relativePath] = local;
        continue;
      }
      const result = mergeSyncedFile({
        path: relativePath,
        base: base?.document,
        local,
        incoming: disk,
      });
      if (result.status !== 'clean') conflictPaths.push(relativePath);
      else if (result.content !== null) merged[relativePath] = result.content;
    }
    if (conflictPaths.length > 0) return { success: true, status: 'conflicts', conflictPaths };
    if (!externalChange) return { success: true, status: 'unchanged' };
    // Assemble in a private scratch directory under userData (redacted content only).
    const scratchRoot = path.join(app.getPath('userData'), 'sync-tmp');
    await fsp.mkdir(scratchRoot, { recursive: true, mode: 0o700 });
    scratch = await fsp.mkdtemp(path.join(scratchRoot, 'merge-'));
    for (const [relativePath, content] of Object.entries(merged)) {
      const target = path.join(scratch, relativePath);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, content, { mode: 0o600 });
    }
    const loaded = await loadCollectionDirectory(scratch);
    return { success: true, status: 'merged', collection: ocToInternal(loaded.collection) };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (scratch) await fsp.rm(scratch, { recursive: true, force: true });
  }
}

export async function resolveSyncConflict(
  directoryPath: string,
  resolution: SyncResolution
): Promise<{ success: boolean; error?: string; remaining?: number }> {
  const dirKey = host.watcherKey(directoryPath);
  const pending = pendingSyncConflicts.get(resolution.conflictId);
  if (!pending || pending.dirKey !== dirKey) {
    return { success: false, error: 'Conflict not found' };
  }
  const { detail } = pending;
  const copyRelativePath = toRelative(directoryPath, pending.copyPath);
  if (resolution.kind === 'keep-both') {
    try {
      await addToManifest(directoryPath, copyRelativePath);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
    pendingSyncConflicts.delete(resolution.conflictId);
    loadedWithGate.get(dirKey)?.add(copyRelativePath);
    emitSyncConflicts(dirKey, directoryPath);
    host.sendFileChange(dirKey, { type: 'added', filePath: pending.copyPath, directoryPath });
    return { success: true, remaining: conflictsFor(dirKey).length };
  }
  // Never destroy a file that has since become a request of its own.
  const current = await asConflictCopy(dirKey, directoryPath, copyRelativePath);
  if (!current) {
    pendingSyncConflicts.delete(resolution.conflictId);
    emitSyncConflicts(dirKey, directoryPath);
    return { success: false, error: 'This file is now a request of its own; nothing was changed.' };
  }
  try {
    const originalPath = host.resolveManagedFile(directoryPath, detail.path);
    if (!originalPath) return { success: false, error: 'Conflict not found' };
    const [local, incoming] = await Promise.all([
      readOrNull(originalPath),
      readOrNull(pending.copyPath),
    ]);
    if (
      local === null ||
      incoming === null ||
      sha256Hex(local) !== pending.localSha ||
      sha256Hex(incoming) !== pending.incomingSha
    ) {
      // Something changed since detection: re-raise against the current files.
      pendingSyncConflicts.delete(resolution.conflictId);
      const info = await asConflictCopy(
        dirKey,
        directoryPath,
        toRelative(directoryPath, pending.copyPath)
      );
      if (info) await reconcileConflictCopy(dirKey, directoryPath, pending.copyPath, info, true);
      else emitSyncConflicts(dirKey, directoryPath);
      return {
        success: false,
        error: 'The files changed since this conflict was found. Review it again.',
      };
    }
    if (resolution.kind === 'content' && detail.strategy !== 'structured') {
      return { success: false, error: 'Pick a version for this file' };
    }
    let content: string | null = null;
    if (resolution.kind === 'content') {
      content = resolveSyncedContent(
        detail.path,
        detail.openCollectionKind ?? 'request',
        resolution.content
      );
    } else if (resolution.choice === 'delete' && !current.highConfidence) {
      // A low-confidence copy ("users 2.yaml") is only a guess: delete drops the
      // copy and never the original.
      content = local;
    } else if (resolution.choice !== 'delete') {
      const side = detail[resolution.choice];
      if (!side.present || side.content === undefined) {
        return { success: false, error: 'That version does not exist' };
      }
      // Validate + redact whenever the file kind is known.
      content = detail.openCollectionKind
        ? resolveSyncedContent(detail.path, detail.openCollectionKind, side.content)
        : side.content;
    }
    if (content !== local) {
      await archive(dirKey, detail.path, local);
      await writeSyncedFile(dirKey, directoryPath, detail.path, content);
    }
    await archive(dirKey, toRelative(directoryPath, pending.copyPath), incoming);
    await removeCopy(dirKey, pending.copyPath);
    pendingSyncConflicts.delete(resolution.conflictId);
    emitSyncConflicts(dirKey, directoryPath);
    return { success: true, remaining: conflictsFor(dirKey).length };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
