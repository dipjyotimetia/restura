import type {
  GitConflictResolution,
  GitMergeConflictDetail,
  GitMergeConflictSummary,
  GitMergeState,
} from '@shared/git-types';
import type { SyncFileConflict, SyncResolutions } from '@shared/sync/engine';
import { useMemo, useState } from 'react';
import { GitMergeResolver } from '@/components/shared/GitMergeResolver';

type ConflictedState = Extract<GitMergeState, { phase: 'conflicted' }>;

function summaryFor(conflict: SyncFileConflict): GitMergeConflictSummary {
  return {
    id: conflict.path,
    path: conflict.path,
    relatedPaths: [],
    status:
      conflict.local === undefined
        ? 'deleted-by-local'
        : conflict.remote === undefined
          ? 'deleted-by-incoming'
          : 'both-modified',
    kind: 'text',
    openCollectionKind:
      conflict.path === 'opencollection.yml'
        ? 'root'
        : conflict.path.endsWith('_folder.yaml')
          ? 'folder'
          : 'request',
  };
}

function side(content: string | undefined) {
  return content === undefined ? { present: false } : { present: true, content };
}

/**
 * Bucket-sync conflicts through the shared Git merge resolver (wrapped, not
 * modified): "local" is this machine, "incoming" is the bucket. Once every
 * file has a resolution, `onResolved` receives final content per path.
 */
export function SyncConflictResolver({
  conflicts,
  onResolved,
}: {
  conflicts: SyncFileConflict[];
  onResolved: (resolutions: SyncResolutions) => Promise<void>;
}) {
  const [resolutions, setResolutions] = useState<SyncResolutions>({});
  const [busy, setBusy] = useState(false);
  const remaining = conflicts.filter((c) => !(c.path in resolutions));
  const state = useMemo<ConflictedState>(
    () => ({
      phase: 'conflicted',
      branch: 'this device',
      mergeHead: 'bucket',
      conflicts: remaining.map(summaryFor),
      suggestedMessage: '',
    }),
    [remaining]
  );

  const getConflict = async (id: string): Promise<GitMergeConflictDetail | string> => {
    const conflict = conflicts.find((c) => c.path === id);
    if (!conflict) return 'Conflict not found.';
    return {
      ...summaryFor(conflict),
      strategy: conflict.structured ? 'structured' : 'choice-only',
      base: side(conflict.base),
      local: side(conflict.local),
      incoming: side(conflict.remote),
      ...(conflict.structured ? { structured: conflict.structured } : {}),
    };
  };

  const resolveConflict = async (resolution: GitConflictResolution): Promise<string | null> => {
    const conflict = conflicts.find((c) => c.path === resolution.conflictId);
    if (!conflict) return 'Conflict not found.';
    let content: string | null;
    if (resolution.kind === 'content') content = resolution.content;
    else if (resolution.choice === 'delete') content = null;
    else {
      const picked =
        resolution.choice === 'base'
          ? conflict.base
          : resolution.choice === 'local'
            ? conflict.local
            : conflict.remote;
      content = picked ?? null;
    }
    // Each answer is bound to the remote bytes it was made against; the engine
    // drops it (and asks again) if the remote moved in the meantime.
    const next = {
      ...resolutions,
      [conflict.path]: {
        content,
        remoteSha256: conflict.remoteSha256,
        localSha256: conflict.localSha256,
      },
    };
    setResolutions(next);
    if (conflicts.every((c) => c.path in next)) {
      setBusy(true);
      try {
        await onResolved(next);
      } catch (error) {
        return error instanceof Error ? error.message : 'Sync failed.';
      } finally {
        setBusy(false);
      }
    }
    return null;
  };

  if (remaining.length === 0) return null;
  return (
    <GitMergeResolver
      state={state}
      title="Changed on both sides"
      description="Local is this device, incoming is the bucket. Resolve every file below; the last one finishes the sync."
      busy={busy}
      getConflict={getConflict}
      resolveConflict={resolveConflict}
      onBusyChange={setBusy}
    />
  );
}
