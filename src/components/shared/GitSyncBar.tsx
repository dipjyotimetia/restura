import type { GitMergeState, GitSyncResult } from '@shared/git-types';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { GitSyncOutcome } from '@/hooks/useGit';
import { cn } from '@/lib/shared/utils';

interface GitSyncBarProps {
  mergeState: GitMergeState | null;
  busy: boolean;
  /** The merge commit message the dialog shows for a resolved merge. */
  mergeMessage: string;
  onBusyChange: (busy: boolean) => void;
  sync: (options?: { message?: string; mergeMessage?: string }) => Promise<GitSyncOutcome>;
  setRemote: (url: string) => Promise<string | null>;
}

type Phase = 'idle' | 'syncing' | 'adding-remote';

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Human summary of a finished sync, for the success toast. */
export function describeSync(result: Extract<GitSyncResult, { status: 'synced' }>): string {
  const parts: string[] = [];
  if (result.committed) parts.push(`committed ${plural(result.committed.changes, 'change')}`);
  if (result.pulled === 'fast-forward') parts.push('pulled remote changes');
  if (result.pulled === 'merged') parts.push('merged remote changes');
  if (result.publishedUpstream) parts.push(`published the branch to ${result.remote}`);
  else if (result.pushed) parts.push(`pushed to ${result.remote}`);
  return parts.length === 0
    ? `${result.branch} is already up to date with ${result.remote}`
    : `Synced ${result.branch}: ${parts.join(', ')}`;
}

/**
 * One-click Git Sync (ADR 0047 P2): commit collection changes, fetch, merge
 * through the structured resolver, push. Conflicts open the resolver above
 * (the dialog renders it from the refreshed merge state); "Continue sync"
 * commits the resolved merge and pushes.
 */
export function GitSyncBar({
  mergeState,
  busy,
  mergeMessage,
  onBusyChange,
  sync,
  setRemote,
}: GitSyncBarProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [note, setNote] = useState('');
  const [needsRemote, setNeedsRemote] = useState(false);
  const [remoteUrl, setRemoteUrl] = useState('');
  const continuing = mergeState?.phase === 'ready-to-commit';
  const blocked = mergeState?.phase === 'conflicted' || mergeState?.phase === 'blocked';
  const working = phase !== 'idle';

  const runSync = async (): Promise<void> => {
    setPhase('syncing');
    onBusyChange(true);
    try {
      const options = continuing
        ? { mergeMessage: mergeMessage.trim() || undefined }
        : { message: note.trim() || undefined };
      const res = await sync(
        Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined))
      );
      if (!res.ok && res.code === 'cancelled') {
        toast.info('Sync cancelled. Nothing you changed was lost.');
        return;
      }
      if (!res.ok) {
        toast.error(`Sync failed: ${res.error}`);
        return;
      }
      const { result } = res;
      switch (result.status) {
        case 'synced':
          setNote('');
          setNeedsRemote(false);
          toast.success(describeSync(result));
          break;
        case 'no-remote':
          setNeedsRemote(true);
          break;
        case 'conflicts':
          toast.error(
            `Sync paused: resolve ${plural(result.state.conflicts.length, 'conflict')} below, then choose Continue sync.`
          );
          break;
        case 'push-rejected':
          toast.error(
            `Push rejected: ${result.remote} has ${plural(result.behind, 'new commit')}. Sync again to merge them.`
          );
          break;
      }
    } catch (error) {
      toast.error(`Sync failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPhase('idle');
      onBusyChange(false);
    }
  };

  const addRemoteAndSync = async (): Promise<void> => {
    const url = remoteUrl.trim();
    if (!url) return;
    setPhase('adding-remote');
    onBusyChange(true);
    let err: string | null;
    try {
      err = await setRemote(url);
    } catch (error) {
      err = error instanceof Error ? error.message : String(error);
    } finally {
      setPhase('idle');
      onBusyChange(false);
    }
    if (err) {
      toast.error(`Add remote failed: ${err}`);
      return;
    }
    setRemoteUrl('');
    setNeedsRemote(false);
    await runSync();
  };

  return (
    <section className="space-y-2 rounded-sp-btn border border-sp-line p-2.5">
      <div className="flex items-center gap-2">
        {!continuing && (
          <Input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            aria-label="Sync note"
            placeholder="Sync note (optional)"
            maxLength={2000}
            disabled={busy || working}
            className="h-7 flex-1 font-mono text-sp-12"
          />
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy || working || blocked}
          onClick={() => void runSync()}
          aria-label={continuing ? 'Continue sync' : 'Sync'}
          className={cn(continuing && 'ml-auto')}
        >
          <RefreshCw className={cn('h-3.5 w-3.5', phase === 'syncing' && 'animate-spin')} />
          {phase === 'syncing' ? 'Syncing…' : continuing ? 'Continue sync' : 'Sync'}
        </Button>
      </div>
      <p className="text-sp-11-5 text-sp-dim">
        {continuing
          ? 'Commits the resolved merge, then pushes.'
          : 'Saves and commits this collection’s changes, pulls and merges the remote, then pushes. Uses your Git credential manager or SSH agent.'}
      </p>
      {needsRemote && (
        <div className="space-y-1.5">
          <p className="text-sp-12 text-warning">
            No remote is configured. Add one (https://, ssh:// or git@ URL) to sync.
          </p>
          <div className="flex items-center gap-2">
            <Input
              value={remoteUrl}
              onChange={(event) => setRemoteUrl(event.target.value)}
              aria-label="Remote URL"
              placeholder="git@github.com:team/collection.git"
              maxLength={2048}
              disabled={busy || working}
              className="h-7 flex-1 font-mono text-sp-12"
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || working || !remoteUrl.trim()}
              onClick={() => void addRemoteAndSync()}
              className="text-sp-accent"
            >
              Add remote and sync
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
