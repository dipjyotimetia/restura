import { type ReactNode, useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ShowMore } from '@/components/shared/ShowMore';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CollectionRunDetail } from '@/features/collections/components/CollectionRunDetail';
import { SidebarEmptyState } from '@/features/collections/components/SidebarEmptyState';
import { CollectionRunnerDialog } from '@/features/collections/components/sidebarLazyDialogs';
import type { CollectionRunResult } from '@/features/collections/lib/collectionRunner';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { useCollectionStore } from '@/store/useCollectionStore';

/** Runs shown before "Show more". */
const RUNS_SHOWN = 5;

function Section({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-1 flex min-h-7 items-center gap-1 pl-1.5">
        <h3 className="text-sp-12 font-medium text-sp-muted">{title}</h3>
        <div className="ml-auto flex items-center">{actions}</div>
      </div>
      {children}
    </section>
  );
}

function SectionAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="px-1.5 text-sp-11 text-sp-muted [&_svg]:size-3"
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** The "Runs" sidebar panel: the recorded collection runs. */
export function RunsPanel() {
  const collectionRuns = useCollectionRunStore((s) => s.runs);
  const clearCollectionRuns = useCollectionRunStore((s) => s.clearRuns);
  const [detailRun, setDetailRun] = useState<CollectionRunResult | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [collectionRerun, setCollectionRerun] = useState<{
    run: CollectionRunResult;
    requestIds: string[];
  } | null>(null);
  const [newRunCollectionId, setNewRunCollectionId] = useState<string | null>(null);
  const collections = useCollectionStore((s) => s.collections);
  const rerunConfig = useMemo(() => {
    if (!collectionRerun) return undefined;
    const config = collectionRerun.run.configuration;
    return {
      selectedIds: collectionRerun.requestIds,
      environmentId: config?.environmentId,
      iterations: config?.iterations,
      delayMs: config?.delayMs,
      stopOnFailure: config?.stopOnFailure,
      retention: config?.retention,
      usedDataFile: config?.usedDataFile,
    };
  }, [collectionRerun]);

  const runnerCollectionId = collectionRerun?.run.collectionId ?? newRunCollectionId;

  return (
    <div className="flex flex-col gap-5 text-xs">
      {(collections.length > 0 || collectionRuns.length > 0) && (
        <Section
          title="Collection runs"
          actions={
            collectionRuns.length > 0 && (
              <SectionAction label="Clear collection runs" onClick={() => setClearOpen(true)}>
                Clear
              </SectionAction>
            )
          }
        >
          {collections.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="mb-1 ml-1.5">
                  Run a collection
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {collections.map((collection) => (
                  <DropdownMenuItem
                    key={collection.id}
                    onSelect={() => setNewRunCollectionId(collection.id)}
                  >
                    {collection.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <ShowMore items={collectionRuns} limit={RUNS_SHOWN}>
            {(run) => (
              <button
                key={run.id}
                type="button"
                onClick={() => setDetailRun(run)}
                className="block w-full space-y-1 rounded-sp-btn px-1.5 py-1.5 text-left hover:bg-sp-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
              >
                <span className="flex items-center gap-2">
                  <span className="flex-1 truncate text-sp-12 text-sp-text" title={run.scopeName}>
                    {run.scopeName}
                  </span>
                  <span className="shrink-0 text-sp-11 text-sp-dim">
                    {formatRelativeTime(run.startedAt)}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-3 text-sp-11 text-sp-muted">
                  {run.summary.failed > 0 && (
                    <span className="text-danger">{run.summary.failed} failed</span>
                  )}
                  <span>{run.summary.passed} passed</span>
                  {run.summary.skipped > 0 && <span>{run.summary.skipped} skipped</span>}
                  {run.outcome === 'aborted' && <span className="text-warning">Stopped</span>}
                </span>
              </button>
            )}
          </ShowMore>
        </Section>
      )}

      {collections.length === 0 && collectionRuns.length === 0 && (
        <SidebarEmptyState title="No runs yet" />
      )}

      <CollectionRunDetail
        run={detailRun}
        otherRuns={collectionRuns.filter((run) => run.collectionId === detailRun?.collectionId)}
        onClose={() => setDetailRun(null)}
        onRerun={(requestIds) => {
          if (!detailRun || requestIds.length === 0) return;
          setDetailRun(null);
          setCollectionRerun({ run: detailRun, requestIds });
        }}
      />
      <CollectionRunnerDialog
        scope={runnerCollectionId ? { collectionId: runnerCollectionId } : null}
        initialConfig={rerunConfig}
        onClose={() => {
          setCollectionRerun(null);
          setNewRunCollectionId(null);
        }}
      />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Clear collection runs?"
        description="The runs and their results are deleted. You can't undo this."
        confirmText="Clear collection runs"
        variant="destructive"
        onConfirm={clearCollectionRuns}
      />
    </div>
  );
}

export default RunsPanel;
