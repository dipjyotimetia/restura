import type {
  GitBranch,
  GitCommit,
  GitConflictResolution,
  GitMergeConflictDetail,
  GitMergeState,
  GitStatus,
  GitStatusFile,
  GitSyncResult,
} from '@shared/git-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getElectronAPI } from '@/lib/shared/platform';
import { asNetworkOp } from '@/store/lib/gitNetworkOps';
import { beginGitOp, endGitOp } from '@/store/lib/gitOpMarker';
import { reloadAfterGitChange } from '@/store/useFileCollectionStore';

export type { GitBranch, GitCommit, GitStatus, GitStatusFile, GitSyncResult };

/** A sync outcome, or an IPC failure carrying its stable error code. */
export type GitSyncOutcome =
  { ok: true; result: GitSyncResult } | { ok: false; error: string; code?: string };

/** The most paths the desktop app accepts in one call (`GitAddFilesInputSchema`). */
const MAX_PATHS_PER_CALL = 1000;

/** Send a long path list in several calls; stops at the first that fails. */
async function inGroups<Result extends { ok: boolean }>(
  filePaths: string[],
  send: (group: string[]) => Promise<Result>
): Promise<Result> {
  let result = await send(filePaths.slice(0, MAX_PATHS_PER_CALL));
  for (let at = MAX_PATHS_PER_CALL; result.ok && at < filePaths.length; at += MAX_PATHS_PER_CALL) {
    result = await send(filePaths.slice(at, at + MAX_PATHS_PER_CALL));
  }
  return result;
}

interface GitState {
  status: GitStatus | null;
  branches: GitBranch[];
  log: GitCommit[];
  loading: boolean;
  error: string | null;
  /** True when the directory isn't a git repo yet — offer `init()`. */
  notARepo: boolean;
  mergeState: GitMergeState | null;
}

/**
 * Renderer wrapper over the Electron git IPC for a single (allow-listed)
 * collection directory. Read ops populate state; writes refresh afterwards.
 * Desktop-only — `api.git` is undefined on web,
 * surfaced as an error rather than throwing.
 */
/** Unknown (null) on either side counts as changed: fail safe. */
function differs(before: string | null, after: string | null): boolean {
  return before === null || after === null || before !== after;
}

export function useGit(directoryPath: string | null) {
  const [state, setState] = useState<GitState>({
    status: null,
    branches: [],
    log: [],
    loading: false,
    error: null,
    notARepo: false,
    mergeState: null,
  });
  const mountedRef = useRef(false);
  const activeDirectoryRef = useRef(directoryPath);
  const requestIdRef = useRef(0);
  activeDirectoryRef.current = directoryPath;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async () => {
    // A callback retained by an earlier directory action must not start a new
    // refresh after the dialog has closed or moved to another directory.
    if (!mountedRef.current || activeDirectoryRef.current !== directoryPath) return;
    const requestId = ++requestIdRef.current;
    const isCurrent = () =>
      mountedRef.current &&
      activeDirectoryRef.current === directoryPath &&
      requestId === requestIdRef.current;
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) {
      if (isCurrent()) {
        setState((s) => ({ ...s, error: 'Git is only available in the desktop app' }));
      }
      return;
    }
    if (isCurrent()) setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const [statusRes, branchRes, logRes, mergeRes] = await Promise.all([
        api.git.status(directoryPath),
        api.git.branchList(directoryPath),
        api.git.log(directoryPath, 20),
        api.git.mergeState(directoryPath),
      ]);
      if (!isCurrent()) return;
      const statusError = statusRes.ok ? null : statusRes.error;
      // The main process tags the "outside a repo" failure with a stable code,
      // so we branch on that instead of matching git's (localized) message.
      const notARepo = !statusRes.ok && statusRes.code === 'not-a-repo';
      setState({
        status: statusRes.ok ? statusRes.status : null,
        branches: branchRes.ok ? branchRes.branches : [],
        log: logRes.ok ? logRes.commits : [],
        loading: false,
        // When the dir simply isn't a repo yet, surface that via `notARepo` (the
        // UI offers Init) rather than as a raw error banner.
        error: notARepo ? null : statusError,
        notARepo,
        mergeState: mergeRes.ok ? mergeRes.state : null,
      });
    } catch (err) {
      // An IPC invoke can reject during teardown / missing handler — never leave
      // the spinner stuck.
      if (isCurrent()) {
        setState((s) => ({
          ...s,
          loading: false,
          error: err instanceof Error ? err.message : 'Git operation failed',
        }));
      }
    }
  }, [directoryPath]);

  useEffect(() => {
    if (directoryPath) void refresh();
  }, [directoryPath, refresh]);

  /**
   * Run a git write with the directory marked as "git is changing it" (see
   * gitOpMarker): watcher events it causes, even ones that beat the reload,
   * are git's, so Keep local never re-saves over them.
   */
  const asGitOp = useCallback(
    async <T>(run: () => Promise<T>): Promise<T> => {
      if (!directoryPath) return run();
      const dir = directoryPath;
      beginGitOp(dir);
      try {
        return await run();
      } finally {
        endGitOp(dir);
      }
    },
    [directoryPath]
  );

  /**
   * A hash of the collection folder's files (path + content): whether a git
   * action changed the worktree. HEAD alone is not enough (a merge commit moves
   * HEAD without touching a file). Null when unknown, which counts as changed.
   */
  const worktreeSnapshot = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git?.worktreeFingerprint || !directoryPath) return null;
    try {
      const res = await api.git.worktreeFingerprint(directoryPath);
      return res.ok ? res.fingerprint : null;
    } catch {
      return null;
    }
  }, [directoryPath]);

  /** Reload when the worktree differs from `before` (unknown counts as changed). */
  const reloadIfChanged = useCallback(
    async (before: string | null) => {
      if (!directoryPath) return;
      const changed = differs(before, await worktreeSnapshot());
      await reloadAfterGitChange(directoryPath, changed).catch(() => null);
    },
    [directoryPath, worktreeSnapshot]
  );

  const init = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) return 'Git unavailable';
    const res = await api.git.init(directoryPath);
    await refresh();
    return res.ok ? null : res.error;
  }, [directoryPath, refresh]);

  const stage = useCallback(
    async (filePaths: string[]): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const res = await inGroups(filePaths, (group) => api.git.add(directoryPath, group));
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh]
  );

  const unstage = useCallback(
    async (filePaths: string[]): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const res = await inGroups(filePaths, (group) => api.git.unstage(directoryPath, group));
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh]
  );

  const discard = useCallback(
    async (filePaths: string[]): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const before = await worktreeSnapshot();
      const res = await api.git.discard(directoryPath, filePaths);
      if (res.ok) await reloadIfChanged(before);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  const diff = useCallback(
    async (filePath: string, staged = false): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const res = await api.git.diff(directoryPath, filePath, staged);
      return res.ok ? res.diff : res.error;
    },
    [directoryPath]
  );

  const commit = useCallback(
    async (message: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      // Commit exactly what is already in the index. The dialog stages files
      // explicitly, so this never sweeps unstaged work into a commit.
      const res = await api.git.commit(directoryPath, message);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh]
  );

  const createBranch = useCallback(
    async (name: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const res = await api.git.createBranch(directoryPath, name);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh]
  );

  const checkout = useCallback(
    async (name: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const before = await worktreeSnapshot();
      const res = await api.git.checkoutBranch(directoryPath, name);
      if (res.ok) {
        // A branch switch rewrites the collection files on disk. Reload from
        // disk explicitly so the in-memory collection reflects the new branch —
        // the chokidar watcher is best-effort and doesn't drive a reload.
        // Best-effort: the branch already switched, so a reload failure must not
        // turn a successful checkout into an error (or escape and stick the
        // caller's spinner). `refresh()` below re-reads git state regardless.
        await reloadIfChanged(before);
      }
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  const fetch = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) return 'Git unavailable';
    const res = await asNetworkOp(directoryPath, 'Fetch', () => api.git.fetch(directoryPath));
    await refresh();
    return res.ok ? null : res.error;
  }, [directoryPath, refresh]);

  const pull = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) return 'Git unavailable';
    const before = await worktreeSnapshot();
    const res = await asNetworkOp(directoryPath, 'Pull', () => api.git.pull(directoryPath));
    if (res.ok) await reloadIfChanged(before);
    await refresh();
    return res.ok ? null : res.error;
  }, [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]);

  const push = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) return 'Git unavailable';
    const res = await asNetworkOp(directoryPath, 'Push', () => api.git.push(directoryPath));
    await refresh();
    return res.ok ? null : res.error;
  }, [directoryPath, refresh]);

  const startMerge = useCallback(
    async (sourceRef: string, expectedSha: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const before = await worktreeSnapshot();
      const res = await api.git.startMerge(directoryPath, sourceRef, expectedSha);
      // Any outcome may rewrite files: a fast-forward, a clean merge, or one left in conflict.
      if (res.ok) await reloadIfChanged(before);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  const getMergeConflict = useCallback(
    async (conflictId: string): Promise<GitMergeConflictDetail | string> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const res = await api.git.getMergeConflict(directoryPath, conflictId);
      return res.ok ? res.conflict : res.error;
    },
    [directoryPath]
  );

  const resolveMergeConflict = useCallback(
    async (resolution: GitConflictResolution): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const before = await worktreeSnapshot();
      const res = await api.git.resolveMergeConflict(directoryPath, resolution);
      if (res.ok && res.state.phase === 'ready-to-commit') await reloadIfChanged(before);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  const abortMerge = useCallback(async (): Promise<string | null> => {
    const api = getElectronAPI();
    if (!api?.git || !directoryPath) return 'Git unavailable';
    const before = await worktreeSnapshot();
    const res = await api.git.abortMerge(directoryPath);
    if (res.ok) await reloadIfChanged(before);
    await refresh();
    return res.ok ? null : res.error;
  }, [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]);

  const completeMerge = useCallback(
    async (message: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git || !directoryPath) return 'Git unavailable';
      const before = await worktreeSnapshot();
      const res = await api.git.completeMerge(directoryPath, message);
      if (res.ok) await reloadIfChanged(before);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  /**
   * One-click Sync. The collection is reloaded whenever the worktree changed,
   * including on failures: a sync can fast-forward or merge before a later
   * step (push, scan) fails, and a stale in-memory copy would overwrite pulled
   * files on the next save. A sync that only committed or pushed, or found
   * nothing, reloads nothing (and raises no in-memory-secrets dialog).
   */
  const sync = useCallback(
    async (options?: { message?: string; mergeMessage?: string }): Promise<GitSyncOutcome> => {
      const api = getElectronAPI();
      if (!api?.git?.sync || !directoryPath) return { ok: false, error: 'Git unavailable' };
      const before = await worktreeSnapshot();
      let res: GitSyncOutcome;
      try {
        res = await asNetworkOp(directoryPath, 'Sync', () => api.git.sync(directoryPath, options));
      } catch (error) {
        res = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (res.ok) {
        // The result says whether files changed: a commit or push alone does not.
        // A continued merge reports 'merged' but may only commit: check the files too.
        const r = res.result;
        const pulled = r.status === 'conflicts' || ('pulled' in r && r.pulled !== 'none');
        const changed = pulled && differs(before, await worktreeSnapshot());
        await reloadAfterGitChange(directoryPath, changed).catch(() => null);
      } else {
        // A failure may follow a fast-forward or merge: compare the worktree.
        await reloadIfChanged(before);
      }
      await refresh();
      return res;
    },
    [directoryPath, refresh, reloadIfChanged, worktreeSnapshot]
  );

  const setRemote = useCallback(
    async (url: string): Promise<string | null> => {
      const api = getElectronAPI();
      if (!api?.git?.setRemote || !directoryPath) return 'Git unavailable';
      const res = await api.git.setRemote(directoryPath, url);
      await refresh();
      return res.ok ? null : res.error;
    },
    [directoryPath, refresh]
  );

  // Only operations that can rewrite collection files are marked (asGitOp).
  const marked = useMemo(() => {
    const wrap =
      <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
      (...args: A) =>
        asGitOp(() => fn(...args));
    return {
      discard: wrap(discard),
      checkout: wrap(checkout),
      pull: wrap(pull),
      startMerge: wrap(startMerge),
      resolveMergeConflict: wrap(resolveMergeConflict),
      abortMerge: wrap(abortMerge),
      completeMerge: wrap(completeMerge),
      sync: wrap(sync),
    };
  }, [
    asGitOp,
    discard,
    checkout,
    pull,
    startMerge,
    resolveMergeConflict,
    abortMerge,
    completeMerge,
    sync,
  ]);

  return {
    ...state,
    refresh,
    diff,
    getMergeConflict,
    init,
    stage,
    unstage,
    commit,
    createBranch,
    fetch,
    push,
    setRemote,
    ...marked,
  };
}
