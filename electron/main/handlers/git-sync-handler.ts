/**
 * One-click Git Sync for a git-backed file collection (ADR 0047, phase 2).
 *
 * Orchestrates the existing hardened primitives (ADR 0043): every command goes
 * through `runGit`, remotes are validated with `sanitiseRemoteUrl` before any
 * network call, and diverged history is merged through the resumable
 * structured-merge machinery in git-merge-handler.ts. Credentials stay with
 * the user's credential manager / SSH agent; Restura stores none.
 *
 *   merge in progress? ─ conflicted → {conflicts}
 *                      └ ready      → commit merge, continue
 *   detached → refuse · no remote → {no-remote}
 *   dirty → secret scan → commit collection files
 *   fetch → behind only → ff · diverged → structured merge (conflicts → stop)
 *   ahead / unpublished → push (rejected → re-fetch → {push-rejected})
 */

import type { GitMergeState, GitSyncCommit, GitSyncPull, GitSyncResult } from '@shared/git-types';
import { loadCollectionDirectory } from '@shared/opencollection/node/fs-reader';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { countCollectionInlineSecrets } from '@shared/secrets/collection-redaction';
import { gitCompleteMerge, gitMergeState, gitStartMerge } from './git-merge-handler';
import {
  ensureDirectoryAllowed,
  GitError,
  runGit,
  sanitiseRefName,
  sanitiseRemoteUrl,
  withGitLock,
} from './git-runtime';

export interface GitSyncOptions {
  /** Optional note appended to the auto-generated commit message. */
  message?: string;
  /** Commit message for a resolved merge that Sync completes ("Continue sync"). */
  mergeMessage?: string;
}

const MAX_ERROR_SUMMARY = 600;

export function buildSyncCommitMessage(changes: number, userMessage?: string): string {
  const head = `Sync from Restura: ${changes} change${changes === 1 ? '' : 's'}`;
  const note = userMessage?.trim();
  return note ? `${head}\n\n${note}` : head;
}

/** Strip `user[:password]@` from any URL in git output and cap its length. */
export function scrubGitOutput(text: string): string {
  const scrubbed = text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, '$1***@')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .join('\n');
  return scrubbed.length > MAX_ERROR_SUMMARY
    ? `${scrubbed.slice(0, MAX_ERROR_SUMMARY)}…`
    : scrubbed;
}

const AUTH_FAILURE_RE =
  /authentication failed|could not read (username|password)|permission denied \(publickey|terminal prompts disabled|invalid username or password|returned error: 40[13]|access denied/i;
const PUSH_REJECTED_RE = /non-fast-forward|\[rejected\]|fetch first|failed to push some refs/i;

/** Run a network command, turning raw git failures into scrubbed, coded errors. */
async function networkGit(dir: string, args: string[]): Promise<string> {
  try {
    return await runGit(dir, args);
  } catch (error) {
    if (!(error instanceof GitError) || error.code !== 'git-error') throw error;
    const summary = scrubGitOutput(error.message);
    if (AUTH_FAILURE_RE.test(error.message)) {
      throw new GitError(
        `Authentication with the remote failed. Check your Git credential manager or SSH agent, then try again.\n${summary}`,
        'auth-failed'
      );
    }
    if (args[0] === 'push' && PUSH_REJECTED_RE.test(error.message)) {
      throw new GitError(summary, 'push-rejected');
    }
    throw new GitError(summary, 'remote-error');
  }
}

async function currentBranch(dir: string): Promise<string> {
  const branch = (await runGit(dir, ['branch', '--show-current'])).trim();
  if (!branch) {
    throw new GitError(
      'Cannot sync while HEAD is detached. Check out a branch first.',
      'detached-head'
    );
  }
  return sanitiseRefName(branch);
}

async function listRemotes(dir: string): Promise<string[]> {
  return (await runGit(dir, ['remote']))
    .split('\n')
    .map((remote) => remote.trim())
    .filter(Boolean);
}

async function upstreamOf(dir: string): Promise<string | null> {
  try {
    const upstream = (
      await runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
    ).trim();
    return upstream ? sanitiseRefName(upstream) : null;
  } catch (error) {
    if (error instanceof GitError && error.code === 'git-error') return null;
    throw error;
  }
}

async function assertRemoteUrl(dir: string, remote: string, push = false): Promise<void> {
  sanitiseRemoteUrl(
    (await runGit(dir, ['remote', 'get-url', ...(push ? ['--push'] : []), remote])).trim()
  );
}

/** Count changed paths under the collection directory (porcelain v2, NUL-separated). */
async function changedPathCount(dir: string): Promise<number> {
  const raw = await runGit(dir, ['status', '--porcelain=v2', '-z', '--', '.']);
  return raw.split('\0').filter((record) => /^[12u?] /.test(record)).length;
}

async function aheadBehind(dir: string, track: string): Promise<{ ahead: number; behind: number }> {
  const raw = (
    await runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...${track}`])
  ).trim();
  const [ahead, behind] = raw.split(/\s+/).map((n) => Number(n) || 0);
  return { ahead: ahead ?? 0, behind: behind ?? 0 };
}

async function assertNoInlineSecrets(dir: string): Promise<void> {
  let count: number;
  try {
    const { collection } = await loadCollectionDirectory(dir);
    count = countCollectionInlineSecrets(ocToInternal(collection));
  } catch (error) {
    throw new GitError(
      `Sync could not read the collection to check it for secrets: ${error instanceof Error ? error.message : String(error)}`,
      'invalid-workspace'
    );
  }
  if (count > 0) {
    throw new GitError(
      `Sync blocked: the collection contains ${count} inline secret${count === 1 ? '' : 's'} (tokens, passwords or secret variables stored as plain values). Move them to the secret vault or an environment, then sync again.`,
      'inline-secrets'
    );
  }
}

interface LocalPhase {
  branch: string;
  remote: string;
  track: string | null;
  hasUpstream: boolean;
  committed: GitSyncCommit | null;
  pulled: GitSyncPull;
  mergeFrom: { ref: string; sha: string } | null;
}

export async function gitSync(
  directoryPath: string,
  options: GitSyncOptions = {}
): Promise<GitSyncResult> {
  const dir = ensureDirectoryAllowed(directoryPath);

  // Resume an interrupted sync: a conflicted merge goes back to the resolver;
  // a resolved one is committed and the sync carries on.
  let pulled: GitSyncPull = 'none';
  const merge: GitMergeState = await gitMergeState(dir);
  if (merge.phase === 'blocked') {
    throw new GitError(
      `Finish the active ${merge.operation} before syncing.`,
      'operation-in-progress'
    );
  }
  if (merge.phase === 'conflicted') {
    return {
      status: 'conflicts',
      branch: merge.branch,
      remote: null,
      committed: null,
      state: merge,
    };
  }
  if (merge.phase === 'ready-to-commit') {
    await gitCompleteMerge(dir, options.mergeMessage?.trim() || merge.suggestedMessage);
    pulled = 'merged';
  }

  const local = await withGitLock(dir, async (): Promise<LocalPhase | { noRemote: string }> => {
    const branch = await currentBranch(dir);
    const remotes = await listRemotes(dir);
    if (remotes.length === 0) return { noRemote: branch };

    let committed: GitSyncCommit | null = null;
    const changes = await changedPathCount(dir);
    if (changes > 0) {
      await assertNoInlineSecrets(dir);
      await runGit(dir, ['add', '-A', '--', '.']);
      await runGit(dir, [
        'commit',
        '-m',
        buildSyncCommitMessage(changes, options.message),
        '--',
        '.',
      ]);
      const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).trim();
      committed = { sha, abbreviatedSha: sha.slice(0, 7), changes };
    }

    const upstream = await upstreamOf(dir);
    const remote = sanitiseRefName(
      upstream
        ? (upstream.split('/')[0] ?? '')
        : remotes.includes('origin')
          ? 'origin'
          : (remotes[0] ?? '')
    );
    await assertRemoteUrl(dir, remote);
    await networkGit(dir, ['fetch', '--prune', remote]);

    let track = upstream;
    if (!track) {
      // No upstream yet: integrate a same-named remote branch if one exists.
      const candidate = `refs/remotes/${remote}/${branch}`;
      const exists = await runGit(dir, ['rev-parse', '--verify', '--quiet', candidate])
        .then(() => true)
        .catch(() => false);
      track = exists ? `${remote}/${branch}` : null;
    }

    let localPulled = pulled;
    let mergeFrom: LocalPhase['mergeFrom'] = null;
    if (track) {
      const { ahead, behind } = await aheadBehind(dir, track);
      if (behind > 0 && ahead === 0) {
        await runGit(dir, ['merge', '--ff-only', track]);
        localPulled = 'fast-forward';
      } else if (behind > 0) {
        const sha = (await runGit(dir, ['rev-parse', '--verify', `${track}^{commit}`])).trim();
        mergeFrom = { ref: track, sha };
      }
    }
    return {
      branch,
      remote,
      track,
      hasUpstream: upstream !== null,
      committed,
      pulled: localPulled,
      mergeFrom,
    };
  });

  if ('noRemote' in local) return { status: 'no-remote', branch: local.noRemote };
  const { branch, remote, track, hasUpstream, committed } = local;
  pulled = local.pulled;

  if (local.mergeFrom) {
    // The merge machinery takes its own lock and re-checks the ref's SHA, so a
    // concurrent ref move between the phases is refused as `stale-ref`.
    const outcome = await gitStartMerge(dir, local.mergeFrom.ref, local.mergeFrom.sha);
    if (outcome.kind === 'conflicted') {
      if (outcome.state.phase !== 'conflicted') {
        throw new GitError('The merge stopped in an unexpected state.', 'git-error');
      }
      return { status: 'conflicts', branch, remote, committed, state: outcome.state };
    }
    if (outcome.kind === 'ready-to-commit') {
      const suggested =
        outcome.state.phase === 'ready-to-commit'
          ? outcome.state.suggestedMessage
          : `Merge ${local.mergeFrom.ref}`;
      await gitCompleteMerge(dir, options.mergeMessage?.trim() || suggested);
      pulled = 'merged';
    } else {
      pulled = 'fast-forward';
    }
  }

  return withGitLock(dir, async (): Promise<GitSyncResult> => {
    const needsPublish = !hasUpstream;
    const ahead = track ? (await aheadBehind(dir, track)).ahead : 0;
    if (!needsPublish && ahead === 0) {
      return {
        status: 'synced',
        branch,
        remote,
        committed,
        pulled,
        pushed: false,
        publishedUpstream: false,
      };
    }
    await assertRemoteUrl(dir, remote, true);
    try {
      if (needsPublish) {
        await networkGit(dir, ['push', '--set-upstream', remote, branch]);
      } else {
        const remoteBranch = sanitiseRefName((track ?? '').slice(remote.length + 1));
        await networkGit(dir, ['push', remote, `refs/heads/${branch}:refs/heads/${remoteBranch}`]);
      }
    } catch (error) {
      if (!(error instanceof GitError) || error.code !== 'push-rejected') throw error;
      await networkGit(dir, ['fetch', '--prune', remote]);
      const behind = track ? (await aheadBehind(dir, track)).behind : 0;
      return { status: 'push-rejected', branch, remote, committed, pulled, behind };
    }
    return {
      status: 'synced',
      branch,
      remote,
      committed,
      pulled,
      pushed: true,
      publishedUpstream: needsPublish,
    };
  });
}

/**
 * Add or replace a remote. Only https://, ssh:// and scp-style git@ URLs are
 * accepted (no file://, ext:: or local paths, no credentials in the URL, no
 * leading '-'), and `--` ends option parsing before the name and URL.
 */
export async function gitSetRemote(
  directoryPath: string,
  url: string,
  name = 'origin'
): Promise<{ remote: string }> {
  const dir = ensureDirectoryAllowed(directoryPath);
  const trimmed = url.trim();
  if (trimmed.startsWith('-')) {
    throw new GitError('Remote URL must be a valid HTTPS or SSH Git URL.', 'invalid-remote-url');
  }
  const safeUrl = sanitiseRemoteUrl(trimmed);
  const remote = sanitiseRefName(name);
  if (remote.includes('/')) throw new GitError(`Invalid remote name: ${name}`, 'invalid-input');
  return withGitLock(dir, async () => {
    const remotes = await listRemotes(dir);
    await runGit(
      dir,
      remotes.includes(remote)
        ? ['remote', 'set-url', '--', remote, safeUrl]
        : ['remote', 'add', '--', remote, safeUrl]
    );
    return { remote };
  });
}
