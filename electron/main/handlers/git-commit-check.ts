/**
 * A commit ends a merge, and says a file is done. Never do that for a file that
 * still has conflict markers, or that Restura cannot read for another reason.
 */

import {
  loadCollectionDirectory,
  UnreadableFileError,
} from '@shared/opencollection/node/fs-reader';
import {
  CONFLICT_MARKER,
  describeUnreadable,
  type UnreadableFile,
} from '@shared/opencollection/unreadable-files';
import { GitError, listPaths, runGit } from './git-runtime';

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
export async function assertStagedReadable(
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
