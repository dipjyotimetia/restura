/**
 * Folder sync for file-backed collections (ADR 0047, phase 1): conflict-copy
 * detection, base snapshots and per-file 3-way merges. Bound to the collection
 * manager's watcher state through `bindFolderSyncHost`.
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { GitConflictResolution, GitMergeConflictDetail } from '@shared/git-types';
import { internalToOC } from '@shared/opencollection/from-internal';
import { collectionToLayoutFiles } from '@shared/opencollection/layout';
import { serializeOpenCollectionMergeFile } from '@shared/opencollection/merge-file';
import { createLogger } from '@shared/runtime/logger';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { classifySyncPath } from '@shared/sync/conflict-copies';
import type { Collection } from '@shared/types';
import { app, type WebContents } from 'electron';
import { z } from 'zod';
import { EVENT } from '../../shared/channels';
import { FilePathSchema } from '../ipc/ipc-validators';
import { isPathRealSafe } from './file-operations';
import { mergeSyncedFile, parseSyncDocument, resolveSyncedContent } from './folder-sync';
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
  managedFiles(dirKey: string, directoryPath: string): Promise<string[]>;
  isRegistered(directoryPath: string): boolean;
}

let host: FolderSyncHost;
export function bindFolderSyncHost(next: FolderSyncHost): void {
  host = next;
}

async function statOrNull(p: string): Promise<unknown> {
  return fsp.stat(p).catch(() => null);
}

export const SetFolderSyncSchema = z.tuple([FilePathSchema, z.boolean()]);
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
  ]),
]);

export function isFolderSyncOn(dirKey: string): boolean {
  return folderSyncDirs.has(dirKey);
}

/** Collection closed: drop its base snapshot. */
export async function forgetFolderSyncBase(dirKey: string): Promise<void> {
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
}

// ---------------------------------------------------------------------------
// Folder sync (ADR 0047, phase 1). Active per directory only while the renderer
// enables it (settings.collectionSync.enabled AND the collections.sync flag);
// otherwise every path above behaves exactly as before.
// ---------------------------------------------------------------------------

const folderSyncDirs = new Set<string>();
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
  /** Absolute path of the provider conflict copy, deleted once the user resolves. */
  copyPath: string | null;
  detail: GitMergeConflictDetail;
}
const pendingSyncConflicts = new Map<string, PendingSyncConflict>();

function toRelative(directoryPath: string, filePath: string): string {
  return path.relative(directoryPath, filePath).split(path.sep).join('/');
}

async function readOrNull(filePath: string): Promise<string | null> {
  try {
    return await fsp.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export async function withRootFile(
  directoryPath: string,
  relativePaths: string[]
): Promise<string[]> {
  const out = new Set(relativePaths);
  for (const root of ['opencollection.yml', 'opencollection.yaml']) {
    if (await statOrNull(path.join(directoryPath, root))) out.add(root);
  }
  return [...out];
}

/** Store the last-synced content of these files (no-op unless folder sync is on). */
export async function recordBase(
  directoryPath: string,
  relativePaths: string[],
  removed: string[] = []
): Promise<void> {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return;
  const files: Record<string, string | null> = {};
  for (const relativePath of relativePaths) {
    files[relativePath] = await readOrNull(path.join(directoryPath, relativePath));
  }
  for (const relativePath of removed) files[relativePath] = null;
  try {
    await getBaseStore().record(dirKey, files);
  } catch (error) {
    log.warn('folder sync: base snapshot not recorded', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Write (or delete) one collection file; the watcher sees it as Restura's own write. */
async function writeSyncedFile(
  dirKey: string,
  directoryPath: string,
  relativePath: string,
  content: string | null
): Promise<void> {
  const target = host.resolveManagedFile(directoryPath, relativePath);
  if (!target) throw new Error(`Refusing to write outside the collection: ${relativePath}`);
  const state = host.selfWriteStates.get(dirKey) ?? {
    active: false,
    expected: new Map(),
    queued: [],
  };
  host.selfWriteStates.set(dirKey, state);
  if (content === null) {
    state.expected.set(target, null);
    await fsp.rm(target, { force: true });
  } else {
    state.expected.set(target, sha256Hex(content));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.restura-${process.pid}.tmp`;
    await fsp.writeFile(temp, content, 'utf8');
    await fsp.rename(temp, target);
  }
  await getBaseStore().record(dirKey, { [relativePath]: content });
}

/** Never silently delete user data: an auto-merged conflict copy is kept under userData. */
async function archiveConflictCopy(dirKey: string, copyPath: string): Promise<void> {
  const archive = path.join(
    app.getPath('userData'),
    'sync-conflicts',
    sha256Hex(dirKey).slice(0, 16),
    `${Date.now()}-${path.basename(copyPath)}`
  );
  await fsp.mkdir(path.dirname(archive), { recursive: true });
  await fsp.copyFile(copyPath, archive);
  await fsp.rm(copyPath, { force: true });
}

function syncConflictDetail(input: {
  id: string;
  relativePath: string;
  copyRelativePath: string | null;
  merge: ReturnType<typeof mergeSyncedFile>;
  baseDocument: unknown;
  local: string | null;
  incoming: string | null;
}): GitMergeConflictDetail {
  const { merge, baseDocument, local, incoming } = input;
  const structured = merge.status === 'conflict';
  return {
    id: input.id,
    path: input.relativePath,
    relatedPaths: input.copyRelativePath ? [input.copyRelativePath] : [],
    status:
      local === null
        ? 'deleted-by-local'
        : incoming === null
          ? 'deleted-by-incoming'
          : 'both-modified',
    kind: 'text',
    ...(structured ? { openCollectionKind: merge.kind } : {}),
    strategy: structured ? 'structured' : 'choice-only',
    base:
      baseDocument === undefined
        ? { present: false }
        : { present: true, content: serializeOpenCollectionMergeFile(baseDocument) },
    local: local === null ? { present: false } : { present: true, content: local },
    incoming: incoming === null ? { present: false } : { present: true, content: incoming },
    ...(structured ? { proposedContent: merge.proposedContent, structured: merge.structured } : {}),
  };
}

function syncConflictId(dirKey: string, relativePath: string): string {
  return `sync-${sha256Hex(`${dirKey}\0${relativePath}`).slice(0, 24)}`;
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

/** Merge a provider conflict copy into its original. Leaves the copy in place on conflict. */
async function reconcileConflictCopy(
  dirKey: string,
  directoryPath: string,
  copyPath: string
): Promise<void> {
  const copyRelativePath = toRelative(directoryPath, copyPath);
  const classified = classifySyncPath(copyRelativePath);
  if (classified.kind !== 'conflict-copy') return;
  const originalPath = host.resolveManagedFile(directoryPath, classified.originalPath);
  if (!originalPath) return;
  const [local, incoming] = await Promise.all([readOrNull(originalPath), readOrNull(copyPath)]);
  // Without its original this is not a copy we can merge (e.g. "get-HTTP2.yml").
  if (local === null || incoming === null) return;
  const base = await getBaseStore().get(dirKey, classified.originalPath);
  const merge = mergeSyncedFile({
    path: classified.originalPath,
    base: base?.document,
    local,
    incoming,
  });
  if (merge.status === 'unsupported') {
    log.warn('folder sync: conflict copy left for manual review', { reason: merge.reason });
    return;
  }
  if (merge.status === 'clean') {
    if (merge.content !== local) {
      await writeSyncedFile(dirKey, directoryPath, classified.originalPath, merge.content);
      host.sendFileChange(dirKey, {
        type: 'modified',
        filePath: originalPath,
        directoryPath,
        lastModified: Date.now(),
      });
    }
    await archiveConflictCopy(dirKey, copyPath);
    return;
  }
  const id = syncConflictId(dirKey, copyRelativePath);
  pendingSyncConflicts.set(id, {
    dirKey,
    directoryPath,
    copyPath,
    detail: syncConflictDetail({
      id,
      relativePath: classified.originalPath,
      copyRelativePath,
      merge,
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
  const classified = classifySyncPath(toRelative(directoryPath, event.filePath));
  if (classified.kind === 'normal') return false;
  if (classified.kind === 'conflict-copy') {
    if (event.type === 'unlink') {
      let dropped = false;
      for (const [id, pending] of pendingSyncConflicts) {
        if (pending.copyPath === event.filePath) {
          pendingSyncConflicts.delete(id);
          dropped = true;
        }
      }
      if (dropped) emitSyncConflicts(dirKey, directoryPath);
    } else {
      try {
        await reconcileConflictCopy(dirKey, directoryPath, event.filePath);
      } catch (error) {
        log.warn('folder sync: conflict copy not reconciled', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  // Placeholders and partial transfers are ignored until the real file lands.
  return true;
}

async function scanForConflictCopies(dirKey: string, directoryPath: string): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await fsp.readdir(directoryPath, { recursive: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const relativePath = entry.split(path.sep).join('/');
    if (relativePath.split('/').some((segment) => segment.startsWith('.'))) continue;
    if (classifySyncPath(relativePath).kind !== 'conflict-copy') continue;
    await reconcileConflictCopy(dirKey, directoryPath, path.join(directoryPath, entry));
  }
}

export async function setFolderSync(
  directoryPath: string,
  enabled: boolean
): Promise<{ success: boolean; error?: string }> {
  const dirKey = host.watcherKey(directoryPath);
  if (!host.isRegistered(directoryPath)) {
    return { success: false, error: 'Access denied' };
  }
  if (!enabled) {
    folderSyncDirs.delete(dirKey);
    dropSyncConflicts(dirKey);
    return { success: true };
  }
  try {
    const wasEnabled = folderSyncDirs.has(dirKey);
    folderSyncDirs.add(dirKey);
    if (!wasEnabled) {
      const managed = await withRootFile(
        directoryPath,
        await host.managedFiles(dirKey, directoryPath)
      );
      // Seed a base only where none exists: an existing one may predate a divergence.
      const missing: string[] = [];
      for (const relativePath of managed) {
        if (!(await getBaseStore().get(dirKey, relativePath))) missing.push(relativePath);
      }
      await recordBase(directoryPath, missing);
      await scanForConflictCopies(dirKey, directoryPath);
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 3-way merge the renderer's unsaved collection with what changed on disk,
 * file by file against the base snapshot. Clean files are written (redacted);
 * conflicting files are left as they are and returned for resolution.
 */
export async function mergeExternalChanges(
  collection: Collection,
  directoryPath: string
): Promise<
  | { success: true; status: 'merged' | 'conflicts'; conflicts: GitMergeConflictDetail[] }
  | { success: false; error: string }
> {
  const dirKey = host.watcherKey(directoryPath);
  if (!folderSyncDirs.has(dirKey)) return { success: false, error: 'Folder sync is off' };
  if (!(await isPathRealSafe(directoryPath))) {
    return { success: false, error: 'Access denied: Path is outside allowed directories' };
  }
  try {
    const localFiles = collectionToLayoutFiles(internalToOC(redactCollectionSecrets(collection)));
    const onDisk = await withRootFile(
      directoryPath,
      await host.managedFiles(dirKey, directoryPath)
    );
    const store = getBaseStore();
    const conflicts: GitMergeConflictDetail[] = [];
    for (const relativePath of new Set([...Object.keys(localFiles), ...onDisk])) {
      if (classifySyncPath(relativePath).kind !== 'normal') continue;
      if (!host.resolveManagedFile(directoryPath, relativePath)) continue;
      const local = localFiles[relativePath] ?? null;
      const disk = await readOrNull(path.join(directoryPath, relativePath));
      if (local === disk) continue;
      const base = await store.get(dirKey, relativePath);
      const diskUnchanged = base !== undefined && disk !== null && sha256Hex(disk) === base.sha256;
      const localUnchanged =
        base !== undefined && local !== null && sha256Hex(local) === base.sha256;
      if (localUnchanged) continue; // disk wins; the renderer reloads it
      if (diskUnchanged) {
        await writeSyncedFile(dirKey, directoryPath, relativePath, local);
        continue;
      }
      const merge = mergeSyncedFile({
        path: relativePath,
        base: base?.document,
        local,
        incoming: disk,
      });
      if (merge.status === 'clean') {
        if (merge.content !== disk) {
          await writeSyncedFile(dirKey, directoryPath, relativePath, merge.content);
        }
        continue;
      }
      const id = syncConflictId(dirKey, relativePath);
      const detail = syncConflictDetail({
        id,
        relativePath,
        copyRelativePath: null,
        merge,
        baseDocument: base?.document,
        local,
        incoming: disk,
      });
      pendingSyncConflicts.set(id, { dirKey, directoryPath, copyPath: null, detail });
      conflicts.push(detail);
    }
    return { success: true, status: conflicts.length > 0 ? 'conflicts' : 'merged', conflicts };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function resolveSyncConflict(
  directoryPath: string,
  resolution: GitConflictResolution
): Promise<{ success: boolean; error?: string; remaining?: number }> {
  const dirKey = host.watcherKey(directoryPath);
  const pending = pendingSyncConflicts.get(resolution.conflictId);
  if (!pending || pending.dirKey !== dirKey) {
    return { success: false, error: 'Conflict not found' };
  }
  const { detail } = pending;
  try {
    let content: string | null = null;
    const choice = resolution.kind === 'choice' ? resolution.choice : null;
    if (choice !== 'delete') {
      const side = choice === null ? null : detail[choice];
      const raw = resolution.kind === 'content' ? resolution.content : side?.content;
      if (raw === undefined || (side && !side.present)) {
        return { success: false, error: 'That version does not exist' };
      }
      // Validate + redact, as the directory save path would.
      content = detail.openCollectionKind
        ? resolveSyncedContent(detail.path, detail.openCollectionKind, raw)
        : raw;
    }
    await writeSyncedFile(dirKey, directoryPath, detail.path, content);
    // The user resolved it: the provider copy has been merged and can go.
    if (pending.copyPath) await fsp.rm(pending.copyPath, { force: true });
    pendingSyncConflicts.delete(resolution.conflictId);
    const remaining = conflictsFor(dirKey).length;
    emitSyncConflicts(dirKey, directoryPath);
    return { success: true, remaining };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}
