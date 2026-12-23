/** What `git status` says about one collection folder, which may sit inside a larger repository. */
import type { GitStatus, GitStatusFile } from '@shared/git-types';
import { GitError, listPaths, repositoryPrefix, runGit } from './git-runtime';

/**
 * Parse `git status --porcelain=v2 --branch -z`. Records are NUL-terminated and
 * paths are verbatim (no C-quoting of non-ASCII / special characters). A rename
 * or copy (`2`) record is followed by one extra NUL field: the original path.
 */
export function parsePorcelainV2(raw: string): GitStatus {
  const files: GitStatusFile[] = [];
  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;

  const records = raw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const line = records[i] ?? '';
    if (line.startsWith('# branch.head ')) {
      const name = line.slice('# branch.head '.length).trim();
      branch = name === '(detached)' ? null : name;
    } else if (line.startsWith('# branch.ab ')) {
      const parts = line.slice('# branch.ab '.length).trim().split(' ');
      ahead = Number((parts[0] ?? '+0').replace(/[+-]/g, '')) || 0;
      behind = Number((parts[1] ?? '-0').replace(/[+-]/g, '')) || 0;
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      const fields = line.split(' ');
      const xy = fields[1] ?? '..';
      const isRename = line.startsWith('2 ');
      const isUnmerged = line.startsWith('u ');
      // Report the current (new) path; skip the rename's original-path field.
      if (isRename) i++;
      const filePath = fields.slice(isRename ? 9 : isUnmerged ? 10 : 8).join(' ');
      if (filePath) {
        files.push({
          path: filePath,
          staged: xy.charAt(0),
          unstaged: xy.charAt(1),
        });
      }
    } else if (line.startsWith('? ')) {
      files.push({ path: line.slice(2), staged: '?', unstaged: '?' });
    }
  }

  return { files, branch, ahead, behind, clean: files.length === 0 };
}

/** The folder's own changes, with paths relative to it. */
export async function statusFromGit(dir: string): Promise<GitStatus> {
  const prefix = await repositoryPrefix(dir);
  const status = parsePorcelainV2(
    await runGit(dir, [
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      // Both halves of a rename: acting on the new path alone would leave the
      // old one's deletion behind (or, on discard, lose the file).
      '--no-renames',
      // Git would report a wholly untracked parent folder as one entry.
      ...(prefix ? ['--untracked-files=all'] : []),
    ])
  );
  if (!prefix) return status;
  // Git reports paths from the repository root, but every command here runs in
  // the collection folder and may only touch files inside it.
  const files = status.files
    .filter((file) => file.path.startsWith(prefix))
    .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
  const outsideChanges = status.files.length - files.length;
  return { ...status, files, ...(outsideChanges > 0 ? { outsideChanges } : {}) };
}

/** `git commit` takes the whole index: refuse when it holds files the dialog does not show. */
export async function assertNothingStagedOutside(dir: string): Promise<void> {
  const prefix = await repositoryPrefix(dir);
  if (!prefix) return;
  const raw = await runGit(dir, ['status', '--porcelain=v2', '-z', '--no-renames']);
  const outside = parsePorcelainV2(raw).files.filter(
    (file) => file.staged !== '.' && file.staged !== '?' && !file.path.startsWith(prefix)
  );
  if (outside.length === 0) return;
  throw new GitError(
    `Files outside this collection are staged: ${listPaths(outside.map((file) => file.path))}. Commit or unstage them with your Git client first.`,
    'outside-changes'
  );
}
