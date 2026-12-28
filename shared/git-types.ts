/**
 * Git data shapes shared between the Electron main-process git handler
 * (electron/main/handlers/git-handler.ts) and the renderer hook
 * (src/hooks/useGit.ts). Defined once here so the IPC producer and consumer
 * can't drift.
 */

import type { OpenCollectionMergeFileKind } from './opencollection/merge-file';
import type { StructuredMerge } from './sync/structured-merge';

export interface GitStatusFile {
  /** Relative to the collection folder, so it can be passed back to stage, diff or discard. */
  path: string;
  /** Index status code from `git status --porcelain` (e.g. 'M', 'A', 'D', '?'). */
  staged: string;
  unstaged: string;
}

export interface GitStatus {
  files: GitStatusFile[];
  branch: string | null;
  ahead: number;
  behind: number;
  /** No change anywhere in the repository (outside the collection folder included). */
  clean: boolean;
  /** Changed files outside the collection folder, when it is a repository subfolder. */
  outsideChanges?: number;
}

export interface GitBranch {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  upstream?: string;
  /** Full commit object ID at the time the branch list was read. */
  oid?: string;
}

export interface GitCommit {
  sha: string;
  abbreviatedSha: string;
  author: string;
  email: string;
  timestamp: number;
  subject: string;
}

/** `merge`: started outside Restura, with conflicts outside the collection folder. */
export type GitMergeOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'unknown';

export interface GitMergeConflictSummary {
  id: string;
  path: string;
  relatedPaths: string[];
  status:
    | 'both-modified'
    | 'both-added'
    | 'deleted-by-local'
    | 'deleted-by-incoming'
    | 'rename'
    | 'unknown';
  kind: 'text' | 'binary' | 'oversized' | 'symlink' | 'submodule';
  openCollectionKind?: OpenCollectionMergeFileKind;
}

export type GitMergeState =
  | {
      phase: 'idle';
      branch: string | null;
      dirty: boolean;
    }
  | {
      phase: 'blocked';
      branch: string | null;
      operation: GitMergeOperation;
    }
  | {
      phase: 'conflicted';
      branch: string;
      mergeHead: string;
      conflicts: GitMergeConflictSummary[];
      suggestedMessage: string;
    }
  | {
      phase: 'ready-to-commit';
      branch: string;
      mergeHead: string;
      suggestedMessage: string;
    };

export type GitMergeOutcome =
  | { kind: 'fast-forward'; head: string }
  | { kind: 'conflicted'; state: Extract<GitMergeState, { phase: 'conflicted' }> }
  | { kind: 'ready-to-commit'; state: Extract<GitMergeState, { phase: 'ready-to-commit' }> };

export interface GitConflictSide {
  present: boolean;
  oid?: string;
  mode?: string;
  content?: string;
}

export interface GitMergeConflictDetail extends GitMergeConflictSummary {
  strategy: 'structured' | 'text' | 'choice-only' | 'unsupported';
  base: GitConflictSide;
  local: GitConflictSide;
  incoming: GitConflictSide;
  proposedContent?: string;
  structured?: StructuredMerge;
}

export type GitConflictResolution =
  | {
      conflictId: string;
      kind: 'content';
      content: string;
    }
  | {
      conflictId: string;
      kind: 'choice';
      choice: 'base' | 'local' | 'incoming' | 'delete';
    };

/** A commit the one-click Sync made from local collection changes. */
export interface GitSyncCommit {
  sha: string;
  abbreviatedSha: string;
  /** Number of changed paths the commit captured. */
  changes: number;
}

export type GitSyncPull = 'none' | 'fast-forward' | 'merged';

/**
 * Outcome of the desktop one-click Sync (ADR 0047, P2). Hard failures
 * (detached HEAD, auth, inline secrets, another operation in progress) are
 * returned as IPC errors with a stable `code` instead.
 */
export type GitSyncResult =
  | {
      status: 'synced';
      branch: string;
      remote: string;
      committed: GitSyncCommit | null;
      pulled: GitSyncPull;
      pushed: boolean;
      /** True when the push published the branch and set its upstream. */
      publishedUpstream: boolean;
    }
  | { status: 'no-remote'; branch: string }
  | {
      status: 'conflicts';
      branch: string;
      remote: string | null;
      committed: GitSyncCommit | null;
      state: Extract<GitMergeState, { phase: 'conflicted' }>;
    }
  | {
      status: 'push-rejected';
      branch: string;
      remote: string;
      committed: GitSyncCommit | null;
      pulled: GitSyncPull;
      /** Commits the remote gained since the push started (after a re-fetch). */
      behind: number;
    };
