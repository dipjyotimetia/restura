import {
  Check,
  GitBranch as GitBranchIcon,
  GitCommit as GitCommitIcon,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { GitChangeGroup, isUnmerged } from '@/components/shared/GitChangeGroup';
import { GitMergeResolver } from '@/components/shared/GitMergeResolver';
import { GitSyncBar } from '@/components/shared/GitSyncBar';
import { GitUnsavedNotice } from '@/components/shared/GitUnsavedNotice';
import { GitWaiting } from '@/components/shared/GitWaiting';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useGit } from '@/hooks/useGit';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { cn } from '@/lib/shared/utils';
import { saveUnsavedAt } from '@/store/lib/fileCollectionSave';

interface GitDialogProps {
  collectionName: string;
  directoryPath: string | null;
  open: boolean;
  onClose: () => void;
}

/**
 * Git collaboration for a registered file-backed collection. Git credentials
 * stay with system Git (SSH agent / credential manager), never in Restura.
 */
export function GitDialog({ collectionName, directoryPath, open, onClose }: GitDialogProps) {
  // Nulling the active directory on close is part of useGit's request lifecycle:
  // pending reads from this dialog session are invalidated before it can reopen.
  const activeDirectoryPath = open ? directoryPath : null;
  const {
    status,
    branches,
    log,
    loading,
    error,
    notARepo,
    mergeState,
    refresh,
    init,
    stage,
    unstage,
    discard,
    diff,
    commit,
    createBranch,
    checkout,
    fetch,
    pull,
    push,
    startMerge,
    getMergeConflict,
    resolveMergeConflict,
    abortMerge,
    completeMerge,
    sync,
    setRemote,
  } = useGit(activeDirectoryPath);
  // Git Sync extends the local git feature, so it is gated only by the
  // collections.sync kill switch and the desktop capability, not by the
  // cloud-sync opt-in (settings.collectionSync.enabled). ADR 0047.
  const syncFlag = useFlag(COLLECTION_SYNC_FLAG);
  const gitSyncAvailable = syncFlag && hasCapability('collections.gitSync');
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [shownDiff, setShownDiff] = useState<{
    folder: string | null | undefined;
    path: string;
    text: string;
  } | null>(null);
  const [discardTarget, setDiscardTarget] = useState<string | null>(null);
  const [mergeSource, setMergeSource] = useState('');
  const [mergeMessage, setMergeMessage] = useState('');
  const [confirmAbort, setConfirmAbort] = useState(false);

  const changedFiles = useMemo(() => status?.files ?? [], [status]);

  // A diff belongs to the folder it was read from.
  const visibleDiff = shownDiff?.folder === activeDirectoryPath ? shownDiff : null;

  const outsideChanges = status?.outsideChanges ?? 0;

  const localBranches = branches.filter((b) => !b.isRemote);
  const stagedFiles = changedFiles.filter(
    (file) => file.staged !== '.' && file.staged !== '?' && !isUnmerged(file)
  );
  const unstagedFiles = changedFiles.filter((file) => file.staged === '?' || file.unstaged !== '.');
  const currentBranch = localBranches.find((branch) => branch.isCurrent);
  const mergeBranches = branches.filter(
    (branch) => !branch.isCurrent && branch.name !== status?.branch && branch.oid
  );
  const mergeActive = mergeState?.phase === 'conflicted' || mergeState?.phase === 'ready-to-commit';

  useEffect(() => {
    if (mergeState?.phase === 'conflicted' || mergeState?.phase === 'ready-to-commit') {
      setMergeMessage(mergeState.suggestedMessage);
    }
  }, [mergeState]);

  // Every git action toggles one shared `busy` flag that disables the dialog;
  // an IPC invoke that rejects (rather than returning an error) must still
  // release it, or the whole dialog stays locked until it is reopened.
  const withBusy = async (op: () => Promise<string | null>): Promise<string | null> => {
    setBusy(true);
    // Any of these can change what the open diff compared.
    setShownDiff(null);
    try {
      return await op();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!message.trim() || stagedFiles.length === 0) return;
    const err = await withBusy(() => commit(message.trim()));
    if (err) {
      toast.error(`Commit failed: ${err}`);
    } else {
      toast.success('Committed');
      setMessage('');
    }
  };

  const handleFileAction = async (action: 'stage' | 'unstage' | 'discard', filePaths: string[]) => {
    const err = await withBusy(async () =>
      action === 'stage'
        ? await stage(filePaths)
        : action === 'unstage'
          ? await unstage(filePaths)
          : await discard(filePaths)
    );
    if (err) toast.error(`${action} failed: ${err}`);
    else if (action === 'discard') toast.success('Discarded local change');
  };

  const handleDiff = async (filePath: string, staged: boolean) => {
    setBusy(true);
    try {
      const result = await diff(filePath, staged);
      const untracked = changedFiles.some((file) => file.path === filePath && file.staged === '?');
      const nothing = untracked
        ? 'This file is new to Git, so there is nothing to compare it with. Stage it to see its contents here.'
        : 'No diff available.';
      setShownDiff({ folder: activeDirectoryPath, path: filePath, text: result || nothing });
    } catch (error) {
      toast.error(`Diff failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  // Git reads the folder: edits still only in the app would be left out, and
  // Sync would call the collection up to date. A merge being continued already
  // has its result on disk, so nothing may be saved over it.
  const saveAndSync: typeof sync = async (options) => {
    const unsaved = mergeActive ? null : await saveUnsavedAt(activeDirectoryPath);
    return unsaved === null ? sync(options) : { ok: false, error: unsaved };
  };

  const handleSync = async (action: 'fetch' | 'pull' | 'push') => {
    const err = await withBusy(async () =>
      action === 'fetch' ? await fetch() : action === 'pull' ? await pull() : await push()
    );
    if (err) toast.error(`${action} failed: ${err}`);
    else toast.success(action === 'push' ? 'Published branch' : `${action} complete`);
  };

  const handleCreateBranch = async () => {
    const name = newBranch.trim();
    if (!name) return;
    const err = await withBusy(() => createBranch(name));
    if (err) toast.error(`Create branch failed: ${err}`);
    else {
      toast.success(`Switched to ${name}`);
      setNewBranch('');
    }
  };

  const handleCheckout = async (name: string) => {
    const err = await withBusy(() => checkout(name));
    if (err) toast.error(`Checkout failed: ${err}`);
    else toast.success(`Switched to ${name}`);
  };

  const handleInit = async () => {
    const err = await withBusy(() => init());
    if (err) toast.error(`Init failed: ${err}`);
    else toast.success('Initialized Git repository');
  };

  const handleStartMerge = async () => {
    const source = mergeBranches.find((branch) => branch.name === mergeSource);
    if (!source?.oid) return;
    const { name: sourceName, oid: sourceOid } = source;
    const err = await withBusy(() => startMerge(sourceName, sourceOid));
    if (err) toast.error(`Merge failed: ${err}`);
    else {
      toast.success('Merge started');
      setMergeSource('');
    }
  };

  const handleAbortMerge = async () => {
    const err = await withBusy(() => abortMerge());
    if (err) toast.error(`Abort failed: ${err}`);
    else toast.success('Merge aborted');
  };

  const handleCompleteMerge = async () => {
    const commitMessage = mergeMessage.trim();
    if (!commitMessage) return;
    const err = await withBusy(() => completeMerge(commitMessage));
    if (err) toast.error(`Merge commit failed: ${err}`);
    else toast.success('Merge committed');
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl h-[80vh] flex flex-col p-0 gap-0">
        {/* pr-14 reserves the top-right corner for DialogContent's absolute close button */}
        <DialogHeader className="py-3 pl-4 pr-14 border-b border-sp-line flex-row items-center justify-between space-y-0">
          <div>
            <DialogTitle className="font-mono text-sm flex items-center gap-2">
              <GitBranchIcon className="h-4 w-4" /> {collectionName}
              {status?.branch && <span className="text-sp-accent">· {status.branch}</span>}
            </DialogTitle>
            <DialogDescription className="sr-only">
              Local git operations for this collection
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void refresh()}
            aria-label="Refresh"
            className="text-sp-muted"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-auto p-4 space-y-5">
          {error && <p className="text-sp-12 text-warning font-mono">{error}</p>}
          <GitWaiting
            directoryPath={activeDirectoryPath}
            reading={!status && !error && !notARepo}
          />

          {notARepo ? (
            /* Directory isn't a git repo yet — offer to initialise it (the local
               "spinup" path; clone-from-remote is deferred). */
            <section className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <GitBranchIcon className="h-8 w-8 text-sp-dim" />
              <p className="text-sp-12 text-sp-muted font-mono max-w-sm">
                This collection folder isn’t a Git repository yet. Initialize one to start tracking
                changes, committing, and branching.
              </p>
              <Button variant="outline" size="sm" disabled={busy} onClick={handleInit}>
                <GitBranchIcon className="h-3.5 w-3.5" />
                Initialize Git repository
              </Button>
            </section>
          ) : (
            // Without an answer from Git there is nothing true to show.
            status && (
              <>
                {mergeState?.phase === 'blocked' && (
                  <section className="rounded-sp-btn border border-warning/30 bg-warning/5 p-3">
                    <div className="text-sp-12 font-medium text-warning">
                      Finish the active {mergeState.operation} first
                    </div>
                    <p className="mt-1 text-sp-11-5 text-sp-muted">
                      Restura will not alter a merge while another Git operation is active.
                    </p>
                  </section>
                )}

                {mergeState?.phase === 'conflicted' && (
                  <GitMergeResolver
                    state={mergeState}
                    busy={busy}
                    getConflict={getMergeConflict}
                    resolveConflict={resolveMergeConflict}
                    onBusyChange={setBusy}
                  />
                )}

                {mergeActive && (
                  <section className="space-y-2 rounded-sp-btn border border-sp-line p-3">
                    <div className="sp-label">
                      {mergeState?.phase === 'ready-to-commit'
                        ? 'Merge ready to commit'
                        : 'Merge controls'}
                    </div>
                    {mergeState?.phase === 'ready-to-commit' && (
                      <>
                        <textarea
                          value={mergeMessage}
                          onChange={(event) => setMergeMessage(event.target.value)}
                          aria-label="Merge commit message"
                          rows={2}
                          className="w-full resize-none rounded-sp-btn border border-sp-line bg-sp-field px-2.5 py-2 font-mono text-sp-12 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent focus:border-sp-line-strong"
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || !mergeMessage.trim()}
                          onClick={() => void handleCompleteMerge()}
                        >
                          Commit merge
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setConfirmAbort(true)}
                      className="ml-2 text-danger hover:bg-danger/10 hover:text-danger"
                    >
                      Abort merge
                    </Button>
                  </section>
                )}

                {gitSyncAvailable && (
                  <GitSyncBar
                    mergeState={mergeState}
                    busy={busy}
                    mergeMessage={mergeMessage}
                    onBusyChange={setBusy}
                    sync={saveAndSync}
                    setRemote={setRemote}
                  />
                )}

                <section className="rounded-sp-btn border border-sp-line p-2.5 flex items-center gap-3 text-sp-12 font-mono">
                  <span className="text-sp-text">{status.branch ?? 'Detached HEAD'}</span>
                  <span className="text-sp-dim">{currentBranch?.upstream ?? 'No upstream'}</span>
                  <span className="ml-auto text-sp-muted">
                    ↑{status?.ahead ?? 0} ↓{status?.behind ?? 0}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || mergeActive}
                    onClick={() => void handleSync('fetch')}
                    className="h-6 px-2 text-sp-accent"
                  >
                    Fetch
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || mergeActive || !status?.clean}
                    onClick={() => void handleSync('pull')}
                    className="h-6 px-2 text-sp-accent"
                  >
                    Pull
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy || mergeActive}
                    onClick={() => void handleSync('push')}
                    className="h-6 px-2 text-sp-accent"
                  >
                    Push
                  </Button>
                </section>

                {/* Changes + commit */}
                <section className="space-y-2">
                  <div className="sp-label">Changes ({changedFiles.length})</div>
                  <GitUnsavedNotice
                    directoryPath={activeDirectoryPath}
                    busy={busy || mergeActive}
                    onSaved={() => void refresh()}
                  />
                  {outsideChanges > 0 && (
                    <p className="text-sp-12 text-sp-muted">
                      {outsideChanges} changed file{outsideChanges === 1 ? '' : 's'} elsewhere in
                      this repository. Commit or stash {outsideChanges === 1 ? 'it' : 'them'} with
                      your Git client before you pull or merge.
                    </p>
                  )}
                  {mergeActive && changedFiles.length > 0 && (
                    <p className="text-sp-12 text-sp-muted">
                      Files cannot be unstaged or discarded during a merge: that would drop the
                      other side’s changes to them. Abort the merge to go back.
                    </p>
                  )}
                  {changedFiles.length === 0 ? (
                    <p className="text-sp-12 text-sp-dim font-mono">
                      {outsideChanges > 0 ? 'No changes in this collection' : 'Working tree clean'}
                    </p>
                  ) : (
                    <>
                      <GitChangeGroup
                        title="Staged"
                        files={stagedFiles}
                        busy={busy}
                        merging={mergeActive}
                        onAction={handleFileAction}
                        onDiff={handleDiff}
                        onDiscard={setDiscardTarget}
                      />
                      <GitChangeGroup
                        title="Unstaged"
                        files={unstagedFiles}
                        busy={busy}
                        merging={mergeActive}
                        onAction={handleFileAction}
                        onDiff={handleDiff}
                        onDiscard={setDiscardTarget}
                      />
                      <textarea
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        aria-label="Commit message"
                        placeholder="Commit message"
                        rows={2}
                        className="w-full px-2.5 py-2 rounded-sp-btn bg-sp-field border border-sp-line text-sp-12 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent focus:border-sp-line-strong resize-none"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={
                          busy || mergeActive || !message.trim() || stagedFiles.length === 0
                        }
                        onClick={handleCommit}
                      >
                        <GitCommitIcon className="h-3.5 w-3.5" />
                        Commit index ({stagedFiles.length} file{stagedFiles.length === 1 ? '' : 's'}
                        )
                      </Button>
                    </>
                  )}
                </section>

                {visibleDiff && (
                  <section className="space-y-2">
                    <div className="sp-label">File diff: {visibleDiff.path}</div>
                    <pre className="max-h-56 overflow-auto rounded-sp-btn border border-sp-line p-2 text-sp-11-5 font-mono whitespace-pre-wrap">
                      {visibleDiff.text}
                    </pre>
                  </section>
                )}

                {/* Branches */}
                <section className="space-y-2">
                  <div className="sp-label">Branches</div>
                  <div className="rounded-sp-btn border border-sp-line max-h-40 overflow-auto p-1">
                    {localBranches.map((b) => (
                      <Button
                        key={b.name}
                        variant="ghost"
                        size="sm"
                        disabled={busy || mergeActive || b.isCurrent}
                        onClick={() => handleCheckout(b.name)}
                        className="h-auto w-full justify-start gap-2 px-2 py-1.5 disabled:cursor-default disabled:opacity-100"
                      >
                        {b.isCurrent ? (
                          <Check className="h-3.5 w-3.5 text-sp-accent shrink-0" />
                        ) : (
                          <span className="w-3.5 shrink-0" />
                        )}
                        <span
                          className={cn(
                            'font-mono text-sp-12 truncate',
                            b.isCurrent ? 'text-sp-text' : 'text-sp-muted'
                          )}
                        >
                          {b.name}
                        </span>
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={mergeSource}
                      onChange={(event) => setMergeSource(event.target.value)}
                      aria-label="Merge source"
                      disabled={
                        busy || mergeActive || mergeState?.phase === 'blocked' || !status?.clean
                      }
                      className="h-7 min-w-0 flex-1 rounded-sp-btn border border-sp-line bg-sp-field px-2 font-mono text-sp-12 focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent focus:border-sp-line-strong disabled:opacity-50"
                    >
                      <option value="">Select branch to merge</option>
                      {mergeBranches.map((branch) => (
                        <option key={branch.name} value={branch.name}>
                          {branch.name}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={
                        busy ||
                        mergeActive ||
                        mergeState?.phase === 'blocked' ||
                        !status?.clean ||
                        !mergeSource
                      }
                      onClick={() => void handleStartMerge()}
                      className="text-sp-accent"
                    >
                      Merge branch
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      value={newBranch}
                      onChange={(e) => setNewBranch(e.target.value)}
                      aria-label="New branch name"
                      placeholder="new-branch-name"
                      className="flex-1 h-7 px-2 rounded-sp-btn bg-sp-field border border-sp-line text-sp-12 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent focus:border-sp-line-strong"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy || mergeActive || !newBranch.trim()}
                      onClick={handleCreateBranch}
                      className="text-sp-muted"
                    >
                      Create
                    </Button>
                  </div>
                </section>

                {/* Recent commits */}
                <section className="space-y-2">
                  <div className="sp-label">Recent commits</div>
                  <div className="space-y-1">
                    {log.map((c) => (
                      <div key={c.sha} className="flex items-baseline gap-2 text-sp-12">
                        <span className="font-mono text-sp-dim">{c.abbreviatedSha}</span>
                        <span className="text-sp-text truncate">{c.subject}</span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )
          )}
        </div>
      </DialogContent>
      <ConfirmDialog
        open={discardTarget !== null}
        onOpenChange={(value) => !value && setDiscardTarget(null)}
        title="Discard local change?"
        description="This restores the selected file from the last commit or removes an untracked file. This cannot be undone."
        confirmText="Discard"
        variant="destructive"
        onConfirm={() => {
          if (discardTarget) void handleFileAction('discard', [discardTarget]);
          setDiscardTarget(null);
        }}
      />
      <ConfirmDialog
        open={confirmAbort}
        onOpenChange={setConfirmAbort}
        title="Abort merge?"
        description="This restores the repository to its exact pre-merge state and discards every resolution made during this merge."
        confirmText="Abort"
        variant="destructive"
        onConfirm={() => {
          setConfirmAbort(false);
          void handleAbortMerge();
        }}
      />
    </Dialog>
  );
}

export default GitDialog;
