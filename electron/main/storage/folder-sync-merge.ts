/**
 * Folder sync (ADR 0047, phase 1): unsaved renderer edits + external changes,
 * merged per file against what this renderer last loaded or saved, in memory.
 * Nothing is written to the collection: the merged collection goes back to the
 * renderer, which stays dirty until the user saves. When the renderer adopts a
 * merge it acknowledges it, and only then do the disk versions it merged
 * become its own snapshot (so the next event is not merged again).
 */

import { randomUUID } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { internalToOC } from '@shared/opencollection/from-internal';
import { type ItemFiles, loadedItemFiles, placeItems } from '@shared/opencollection/item-files';
import { settleFiles } from '@shared/opencollection/keep-content';
import { collectionToLayout, serializeDocument } from '@shared/opencollection/layout';
import { loadCollectionDirectory } from '@shared/opencollection/node/fs-reader';
import { type SourceFile, sourceFile, sourceTree } from '@shared/opencollection/source-files';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { FOLDER_META } from '@shared/opencollection/unreadable-files';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import type { Collection } from '@shared/types';
import { app } from 'electron';
import { isImplied } from './collection-save-content';
import { isPathRealSafe } from './file-operations';
import { mergeSyncedFile, parseSyncDocument } from './folder-sync';
import { isSafeRelative, readOrNull } from './folder-sync-fs';
import { sha256Hex } from './sync-base-store';

export interface FileSnapshot {
  sha256: string;
  document?: unknown;
}

export type MergeExternalResult =
  | {
      success: true;
      status: 'unchanged' | 'merged' | 'conflicts';
      collection?: unknown;
      /** The file of each item of `collection`. */
      itemFiles?: ItemFiles;
      conflictPaths?: string[];
      /** Pass to ackMergeExternal once the renderer adopted `collection`. */
      mergeId?: string;
    }
  | { success: false; error: string };

export interface ExternalMergeDeps {
  watcherKey(directoryPath: string): string;
  isOn(dirKey: string): boolean;
  /** What a gated load would read, plus the files already known. */
  syncedFiles(dirKey: string, directoryPath: string): Promise<string[]>;
  /** Not collection content for a merge (partial, placeholder, auto-handled copy). */
  isSkipped(dirKey: string, directoryPath: string, relativePath: string): Promise<boolean>;
  /** The renderer's own snapshot, else the sync base. */
  baseFor(dirKey: string, relativePath: string): Promise<FileSnapshot | undefined>;
  recordSelf(dirKey: string, relativePath: string, snapshot: FileSnapshot | null): void;
}

export function createExternalMerger(deps: ExternalMergeDeps) {
  /** The latest unacknowledged merge per directory: disk versions it merged. */
  const pending = new Map<string, { id: string; files: Map<string, FileSnapshot | null> }>();

  /** The files that a save of `collection` would write, each as edited since `baseFor`. */
  async function localLayout(
    collection: Collection,
    directoryPath: string,
    itemFiles: ItemFiles,
    onDisk: readonly string[]
  ): Promise<Record<string, string>> {
    const inWindow = [...new Set(Object.values(itemFiles))].filter(isSafeRelative);
    const files = new Map<string, SourceFile>();
    for (const file of inWindow) {
      const base = await deps.baseFor(deps.watcherKey(directoryPath), file);
      const raw = await readOrNull(path.join(directoryPath, file));
      const document = base?.document ?? (raw === null ? undefined : parseSyncDocument(file, raw));
      const source = sourceFile(file, document);
      if (source) files.set(file, source);
      // A folder without settings of its own is named after its directory.
      else if (file.endsWith(`/${FOLDER_META}`)) {
        files.set(file, { path: file, name: path.posix.basename(path.posix.dirname(file)) });
      }
    }
    const { items } = collection;
    const layout = collectionToLayout(internalToOC(collection), {
      sources: sourceTree(items, itemFiles, files),
      reserved: inWindow.length > 0 ? onDisk.filter((file) => !inWindow.includes(file)) : [],
      ...(onDisk.includes('opencollection.yaml') &&
        !onDisk.includes('opencollection.yml') && { rootFile: 'opencollection.yaml' }),
    });
    const placed = placeItems(items, layout.nodes);
    const settled = settleFiles({ layout, placed, withSecrets: layout });
    const implied = new Set(
      placed.filter(({ node }) => isImplied(node, layout)).map(({ node }) => node.path)
    );
    return Object.fromEntries(
      Object.entries(layout.documents)
        .filter(([file]) => !implied.has(file))
        .map(([file, document]) => [
          file,
          serializeDocument(settled.get(file)?.document ?? document),
        ])
    );
  }

  async function mergeExternalChanges(
    collection: Collection,
    directoryPath: string,
    itemFiles: ItemFiles = {}
  ): Promise<MergeExternalResult> {
    const dirKey = deps.watcherKey(directoryPath);
    if (!deps.isOn(dirKey)) return { success: false, error: 'Folder sync is off' };
    if (!(await isPathRealSafe(directoryPath))) {
      return { success: false, error: 'Access denied: Path is outside allowed directories' };
    }
    let scratch: string | null = null;
    try {
      const onDisk = await deps.syncedFiles(dirKey, directoryPath);
      const localFiles = await localLayout(
        redactCollectionSecrets(collection),
        directoryPath,
        itemFiles,
        onDisk
      );
      const merged: Record<string, string> = {};
      const seen = new Map<string, FileSnapshot | null>();
      const conflictPaths: string[] = [];
      let externalChange = false;
      for (const relativePath of new Set([...Object.keys(localFiles), ...onDisk])) {
        if (
          !isSafeRelative(relativePath) ||
          (await deps.isSkipped(dirKey, directoryPath, relativePath))
        ) {
          continue;
        }
        const local = localFiles[relativePath] ?? null;
        const disk = await readOrNull(path.join(directoryPath, relativePath));
        const base = await deps.baseFor(dirKey, relativePath);
        const diskSha = disk === null ? null : sha256Hex(disk);
        if (diskSha !== null ? base?.sha256 !== diskSha : base !== undefined) {
          externalChange = true;
          seen.set(
            relativePath,
            disk === null || diskSha === null
              ? null
              : { sha256: diskSha, document: parseSyncDocument(relativePath, disk) }
          );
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
      const mergeId = randomUUID();
      pending.set(dirKey, { id: mergeId, files: seen });
      const adopted = ocToInternal(loaded.collection);
      return {
        success: true,
        status: 'merged',
        collection: adopted,
        itemFiles: loadedItemFiles(adopted.items, loaded.itemFiles),
        mergeId,
      };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (scratch) await fsp.rm(scratch, { recursive: true, force: true });
    }
  }

  /**
   * The renderer adopted merge `mergeId`: the disk versions it merged are now
   * its own. A file that changed again since is left alone (still external).
   */
  async function ackMergeExternal(
    directoryPath: string,
    mergeId: string
  ): Promise<{ success: boolean; error?: string }> {
    const dirKey = deps.watcherKey(directoryPath);
    const entry = pending.get(dirKey);
    if (!entry || entry.id !== mergeId) return { success: false, error: 'Unknown merge' };
    pending.delete(dirKey);
    for (const [relativePath, snapshot] of entry.files) {
      const disk = await readOrNull(path.join(directoryPath, relativePath));
      const now = disk === null ? null : sha256Hex(disk);
      if (now !== (snapshot?.sha256 ?? null)) continue;
      deps.recordSelf(dirKey, relativePath, snapshot);
    }
    return { success: true };
  }

  return {
    mergeExternalChanges,
    ackMergeExternal,
    forget: (dirKey: string) => pending.delete(dirKey),
    clear: () => pending.clear(),
  };
}
