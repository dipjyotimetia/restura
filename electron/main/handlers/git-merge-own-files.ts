/**
 * Files Restura writes for itself are merged by Restura: the list of the files
 * it manages, and where a workflow's steps sit on the canvas. Two people who
 * each add a request change the same lines of the list, so Git calls it a
 * conflict, but there is nothing in it for a person to decide.
 */

import { existsSync } from 'node:fs';
import { lstat, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '@shared/object-keys';
import { createStructuredMerge } from '@shared/sync/structured-merge';
import { GitError, resolveWithin, runGit } from './git-runtime';

const MANAGED_FILES = '.restura-managed-files.json';
const WORKFLOWS = 'workflows';
const WORKFLOW_LAYOUT = /^workflows\/[^/]+\/layout\.restura\.json$/;

type Stage = 1 | 2 | 3;

/** Merge and stage these files wherever Git left them in conflict; every other file is left alone. */
export async function settleOwnFiles(directory: string): Promise<void> {
  const raw = await runGit(directory, ['ls-files', '-u', '-z', '--', MANAGED_FILES, WORKFLOWS]);
  const conflicts = new Map<string, Map<Stage, string>>();
  for (const record of raw.split('\0')) {
    const [metadata = '', file] = record.split('\t');
    const [mode, oid, stage] = metadata.split(' ');
    if (!file || !oid || !mode?.startsWith('100')) continue;
    if (file !== MANAGED_FILES && !WORKFLOW_LAYOUT.test(file)) continue;
    const stages = conflicts.get(file) ?? new Map<Stage, string>();
    conflicts.set(file, stages.set(Number(stage) as Stage, oid));
  }
  for (const [file, stages] of conflicts) {
    const read = async (stage: Stage): Promise<unknown> => {
      const oid = stages.get(stage);
      if (!oid) return undefined;
      try {
        return JSON.parse(await runGit(directory, ['cat-file', 'blob', oid]));
      } catch {
        return undefined;
      }
    };
    const [base, local, incoming] = await Promise.all([read(1), read(2), read(3)]);
    const merged =
      file === MANAGED_FILES
        ? mergeManagedFiles(base, local, incoming, (listed) => existsWithin(directory, listed))
        : mergeWorkflowLayout(base, local, incoming);
    // Deleted on one side with its workflow, or not Restura's format: the person decides.
    if (merged === undefined) continue;
    await safeWriteConflictFile(directory, file, `${JSON.stringify(merged, null, 2)}\n`);
    await runGit(directory, ['add', '--', file]);
  }
}

function existsWithin(directory: string, file: string): boolean {
  try {
    return existsSync(resolveWithin(directory, file));
  } catch {
    return false; // a forged entry that points outside the folder
  }
}

function listedFiles(document: unknown): string[] | undefined {
  if (!isRecord(document) || document.version !== 1 || !Array.isArray(document.files)) {
    return undefined;
  }
  return document.files.filter((file): file is string => typeof file === 'string');
}

/**
 * What both list, and what one side added. A file one side removed stays only
 * while it is still there: the other side changed it, and that is a conflict.
 */
export function mergeManagedFiles(
  base: unknown,
  local: unknown,
  incoming: unknown,
  exists: (file: string) => boolean
): { version: 1; files: string[] } | undefined {
  const ours = listedFiles(local);
  const theirs = listedFiles(incoming);
  if (!ours && !theirs) return undefined;
  const before = new Set(listedFiles(base));
  const files = [...new Set([...(ours ?? []), ...(theirs ?? [])])].filter(
    (file) =>
      (ours?.includes(file) ?? true) === (theirs?.includes(file) ?? true) ||
      !before.has(file) ||
      exists(file)
  );
  return { version: 1, files };
}

/** Step positions merge per step; a step both moved stays where this side put it. */
export function mergeWorkflowLayout(base: unknown, local: unknown, incoming: unknown): unknown {
  if (!isRecord(local) || !isRecord(incoming)) return undefined;
  return createStructuredMerge(base ?? {}, local, incoming).result;
}

/** Replace one conflicted file, never through a symbolic link or outside the folder. */
export async function safeWriteConflictFile(
  directory: string,
  relativePath: string,
  content: string
): Promise<void> {
  const target = resolveWithin(directory, relativePath);
  const realRoot = await realpath(directory);
  let current = path.dirname(target);
  const segments: string[] = [];
  while (current !== directory && current !== path.dirname(current)) {
    segments.unshift(path.basename(current));
    current = path.dirname(current);
  }
  let checked = directory;
  for (const segment of segments) {
    checked = path.join(checked, segment);
    const stat = await lstat(checked);
    if (stat.isSymbolicLink())
      throw new GitError('Refusing to write through a symbolic link.', 'forbidden');
    const real = await realpath(checked);
    if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) {
      throw new GitError('Resolved path escapes the collection directory.', 'forbidden');
    }
  }
  const temporary = path.join(path.dirname(target), `.restura-merge-${process.pid}-${Date.now()}`);
  await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
  try {
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
