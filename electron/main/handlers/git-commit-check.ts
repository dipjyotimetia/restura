/**
 * A commit ends a merge, and says a file is done. Never do that for a file that
 * still has conflict markers, or that Restura cannot read for another reason.
 */

import { readFile } from 'node:fs/promises';
import {
  loadCollectionDirectory,
  UnreadableFileError,
} from '@shared/opencollection/node/fs-reader';
import {
  CONFLICT_MARKER,
  describeUnreadable,
  hasConflictMarkers,
  type UnreadableFile,
} from '@shared/opencollection/unreadable-files';
import { GitError, listPaths, resolveWithin, runGit } from './git-runtime';

/**
 * During a merge the index holds the other side's work and which conflicts are
 * open. Taking a file out of it, or restoring it from HEAD, would drop that
 * side without a word, and the merge commit would then push the loss.
 */
export async function assertNoMerge(dir: string, action: 'discard' | 'unstage'): Promise<void> {
  const mergeHead = await runGit(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).catch(
    () => ''
  );
  if (!mergeHead.trim()) return;
  throw new GitError(
    `Cannot ${action} files during a merge: the other side's changes to them would be lost. Resolve the conflicts and commit the merge, or abort it.`,
    'merge-in-progress'
  );
}

/** Staging an unmerged file calls it resolved: refuse one that still has the markers in it. */
export async function assertNoConflictMarkers(dir: string, paths: string[]): Promise<void> {
  const raw = await runGit(dir, ['ls-files', '-u', '-z', '--', ...paths]);
  const unmerged = new Set(
    raw
      .split('\0')
      .filter(Boolean)
      .map((record) => record.slice(record.indexOf('\t') + 1))
  );
  const marked: string[] = [];
  for (const file of unmerged) {
    const text = await readFile(resolveWithin(dir, file), 'utf8').catch(() => '');
    if (CONFLICT_MARKER.test(text)) marked.push(file);
  }
  if (marked.length === 0) return;
  throw new GitError(
    `Nothing was staged. These files still have Git conflict markers: ${listPaths(marked)}. Resolve the conflicts first.`,
    'invalid-collection-file'
  );
}

/** Check a merge commit: no conflict may be left, not even in a file nobody staged. */
export async function assertMergeReadable(
  dir: string,
  unreadable: readonly UnreadableFile[]
): Promise<void> {
  await assertStagedReadable(dir, unreadable);
  await assertNoneIncluded(dir, unreadable.filter(hasConflictMarkers), ['status', '--porcelain']);
}

/** Check a commit of the paths named, of everything (`all`), or of what is staged. */
export async function assertCommitReadable(
  dir: string,
  { all, paths }: { all?: boolean; paths?: string[] }
): Promise<void> {
  const unreadable = await loadCollectionDirectory(dir, { keepGoing: true }).then(
    (loaded) => loaded.unreadableFiles,
    // Without a readable root there is no collection to protect, except that root.
    (error: unknown) => (error instanceof UnreadableFileError ? [error.file] : [])
  );
  if (!all && !paths?.length) return assertStagedReadable(dir, unreadable);
  const asked = unreadable.filter((file) => all || paths?.includes(file.path));
  await assertNoneIncluded(dir, asked, ['status', '--porcelain']);
}

/** Check a commit of what is staged, given what cannot be read in the folder. */
async function assertStagedReadable(
  dir: string,
  unreadable: readonly UnreadableFile[]
): Promise<void> {
  await assertNoneIncluded(dir, unreadable, ['diff', '--cached', '--raw']);
  // Fixed in the folder since, but the version with the markers is what Git would commit.
  const added = ['diff', '--cached', '--name-only', '--diff-filter=d', '-G^<<<<<<<'];
  const options = ['--relative', '-z', '--no-ext-diff', '--no-textconv', '--', '.'];
  const touched = (await runGit(dir, [...added, ...options]))
    .split('\0')
    .filter((file) => /\.ya?ml$/i.test(file));
  const marked: string[] = [];
  for (const file of touched) {
    if (CONFLICT_MARKER.test(await runGit(dir, ['cat-file', 'blob', `:./${file}`])))
      marked.push(file);
  }
  if (marked.length === 0) return;
  throw new GitError(
    `Nothing was committed. The staged version still has Git conflict markers: ${listPaths(marked)}. Stage the fixed version first.`,
    'invalid-collection-file'
  );
}

async function assertNoneIncluded(
  dir: string,
  unreadable: readonly UnreadableFile[],
  query: string[]
): Promise<void> {
  const included: string[] = [];
  for (const file of unreadable) {
    if ((await runGit(dir, [...query, '--', file.path])).trim()) {
      included.push(describeUnreadable(file));
    }
  }
  if (included.length === 0) return;
  throw new GitError(
    `Nothing was committed. ${included.join('. ')}. Fix ${included.length === 1 ? 'the file' : 'these files'} first, or commit from a terminal.`,
    'invalid-collection-file'
  );
}
