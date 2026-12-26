import { Copy, Download, RotateCw } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ShowMore } from '@/components/shared/ShowMore';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HelpTip, MethodChip } from '@/components/ui/spatial';
import { CollectionRunDetail } from '@/features/collections/components/CollectionRunDetail';
import { SidebarEmptyState } from '@/features/collections/components/SidebarEmptyState';
import { CollectionRunnerDialog } from '@/features/collections/components/sidebarLazyDialogs';
import type { CollectionRunResult } from '@/features/collections/lib/collectionRunner';
import { renderLoadRunsCsv, renderLoadRunsJson } from '@/features/load-testing/lib/loadRunExport';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { downloadBlob } from '@/lib/shared/file-utils';
import { getElectronAPI } from '@/lib/shared/platform';
import { requestContentKey } from '@/store/lib/requestContentKey';
import { useActiveTabField } from '@/store/selectors';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { type LoadTestRun, useLoadTestStore } from '@/store/useLoadTestStore';
import { useMockStore } from '@/store/useMockStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import type { RequestTab } from '@/types';

/** Runs shown before "Show more". */
const RUNS_SHOWN = 5;

function Section({
  title,
  help,
  actions,
  children,
}: {
  title: string;
  help?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-1 flex min-h-7 items-center gap-1 pl-1.5">
        <h3 className="text-sp-12 font-medium text-sp-muted">{title}</h3>
        {help}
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

/**
 * The "Runs" sidebar panel: the desktop mock server while it runs, and the
 * recorded collection runs and load tests.
 */
export function RunsPanel() {
  const mockStatus = useMockStore((s) => s.status);
  const mockRoutes = useMockStore((s) => s.routes);
  const setMockStatus = useMockStore((s) => s.setStatus);
  const setMockRoutes = useMockStore((s) => s.setRoutes);
  const runs = useLoadTestStore((s) => s.runs);
  const clearRuns = useLoadTestStore((s) => s.clearRuns);
  const collectionRuns = useCollectionRunStore((s) => s.runs);
  const clearCollectionRuns = useCollectionRunStore((s) => s.clearRuns);
  const [detailRun, setDetailRun] = useState<CollectionRunResult | null>(null);
  const [pendingClear, setPendingClear] = useState<'collection' | 'load' | null>(null);
  const [collectionRerun, setCollectionRerun] = useState<{
    run: CollectionRunResult;
    requestIds: string[];
  } | null>(null);
  const [newRunCollectionId, setNewRunCollectionId] = useState<string | null>(null);
  const collections = useCollectionStore((s) => s.collections);
  // The load-test dialog lives in the HTTP request builder.
  const canLoadTest = useActiveTabField((tab) => tab?.request.type === 'http' && !tab.modeOverride);
  const showLoadTests = canLoadTest || runs.length > 0;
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

  const stopMock = async () => {
    const api = getElectronAPI();
    if (!api?.mock) return;
    const res = await api.mock.stop();
    if (res.ok) {
      setMockStatus(res.status);
      setMockRoutes([]);
      toast.success('Mock server stopped');
    } else {
      toast.error(`Failed to stop mock server: ${res.error}`);
    }
  };

  const copyUrl = () => {
    if (!mockStatus.baseUrl) return;
    void navigator.clipboard.writeText(mockStatus.baseUrl);
    toast.success('Base URL copied');
  };

  const rerun = (run: LoadTestRun) => {
    const { tabs, activeTabId, openTab, switchTab } = useRequestStore.getState();
    // Use the tab the run came from, unless it says something else by now.
    const recorded = requestContentKey({ name: run.request.name, request: run.request });
    const isRecorded = (tab: RequestTab) =>
      requestContentKey({ name: tab.request.name, request: tab.request }) === recorded;
    const open =
      tabs.find((tab) => tab.id === activeTabId && isRecorded(tab)) ?? tabs.find(isRecorded);
    if (open) switchTab(open.id);
    else openTab(run.request, { switchTo: true });
    useUiStore
      .getState()
      .setLoadTestOpen(true, { iterations: run.iterations, concurrency: run.concurrency });
  };

  const runnerCollectionId = collectionRerun?.run.collectionId ?? newRunCollectionId;

  return (
    <div className="flex flex-col gap-5 text-xs">
      {/* Started from a collection's menu, so there is nothing to show until then. */}
      {mockStatus.running && (
        <Section
          title="Mock server"
          help={
            mockRoutes.some((route) => route.stub) && (
              <HelpTip label="stub routes">
                A stub route has no recorded response. Send its request once and start the server
                again to replay the real one.
              </HelpTip>
            )
          }
          actions={
            <SectionAction label="Stop mock server" onClick={stopMock}>
              Stop
            </SectionAction>
          }
        >
          <button
            type="button"
            aria-label={`Copy mock server URL ${mockStatus.baseUrl ?? ''}`.trim()}
            onClick={copyUrl}
            className="flex w-full items-center gap-2 rounded-sp-btn px-1.5 py-1.5 text-left hover:bg-sp-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent"
          >
            <span className="flex-1 truncate font-mono text-sp-11 text-sp-text">
              {mockStatus.baseUrl}
            </span>
            <Copy className="size-3 shrink-0 text-sp-muted" aria-hidden="true" />
          </button>
          <ul className="max-h-56 overflow-auto">
            {mockRoutes.map((route, i) => (
              <li
                key={`${route.method}-${route.path}-${i}`}
                className="flex items-center gap-2 px-1.5 py-1"
              >
                <MethodChip method={route.method} size="sm" className="shrink-0" />
                <span className="truncate font-mono text-sp-11 text-sp-muted">{route.path}</span>
                {route.stub && <span className="ml-auto text-sp-11 text-warning">stub</span>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(collections.length > 0 || collectionRuns.length > 0) && (
        <Section
          title="Collection runs"
          actions={
            collectionRuns.length > 0 && (
              <SectionAction
                label="Clear collection runs"
                onClick={() => setPendingClear('collection')}
              >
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

      {collections.length === 0 &&
        collectionRuns.length === 0 &&
        !showLoadTests &&
        !mockStatus.running && <SidebarEmptyState title="No runs yet" />}

      {showLoadTests && (
        <Section
          title="Load tests"
          actions={
            runs.length > 0 && (
              <>
                <SectionAction
                  label="Export load test runs as JSON"
                  onClick={() => downloadBlob(renderLoadRunsJson(runs), 'restura-load-runs.json')}
                >
                  <Download aria-hidden="true" /> JSON
                </SectionAction>
                <SectionAction
                  label="Export load test runs as CSV"
                  onClick={() =>
                    downloadBlob(renderLoadRunsCsv(runs), 'restura-load-runs.csv', 'text/csv')
                  }
                >
                  <Download aria-hidden="true" /> CSV
                </SectionAction>
                <SectionAction label="Clear load test runs" onClick={() => setPendingClear('load')}>
                  Clear
                </SectionAction>
              </>
            )
          }
        >
          {canLoadTest && (
            <Button
              variant="outline"
              size="sm"
              className="mb-1 ml-1.5"
              onClick={() => useUiStore.getState().setLoadTestOpen(true)}
            >
              Run load test
            </Button>
          )}
          {runs.length > 0 && (
            <p className="px-1.5 py-1 text-sp-11 text-sp-muted">Kept until you close Restura</p>
          )}
          <ShowMore items={runs} limit={RUNS_SHOWN}>
            {(run) => (
              <div key={run.id} className="space-y-1 rounded-sp-btn px-1.5 py-1.5">
                <div className="flex items-center gap-2">
                  <MethodChip method={run.method} size="sm" className="shrink-0" />
                  <span
                    className="flex-1 truncate font-mono text-sp-11 text-sp-text"
                    title={run.url}
                  >
                    {run.url}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0 text-sp-muted [&_svg]:size-3"
                    aria-label="Re-run load test"
                    title="Re-run load test"
                    onClick={() => rerun(run)}
                  >
                    <RotateCw aria-hidden="true" />
                  </Button>
                </div>
                <div className="grid grid-cols-4 gap-1 font-mono text-sp-11 text-sp-muted tabular-nums">
                  <span title="Requests per second">{run.rps.toFixed(0)} rps</span>
                  {(['p50', 'p95', 'p99'] as const).map((p) => (
                    <span
                      key={p}
                      title={`${p.slice(1)}% of requests were at least this fast, in ms`}
                    >
                      {p} {run.stats.count > 0 ? run.stats[p].toFixed(0) : '–'}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-x-3 text-sp-11 text-sp-muted">
                  <span>
                    {run.stats.count + run.stats.errors}
                    {run.stopped && ` of ${run.iterations}`} sent
                  </span>
                  {run.stats.errors > 0 && (
                    <span className="text-danger">{run.stats.errors} failed</span>
                  )}
                  {run.stopped && <span className="text-warning">Stopped</span>}
                  <span className="ml-auto text-sp-dim">{formatRelativeTime(run.completedAt)}</span>
                </div>
              </div>
            )}
          </ShowMore>
        </Section>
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
        open={pendingClear !== null}
        onOpenChange={(open) => {
          if (!open) setPendingClear(null);
        }}
        title={pendingClear === 'load' ? 'Clear load test runs?' : 'Clear collection runs?'}
        description="The runs and their results are deleted. You can't undo this."
        confirmText={pendingClear === 'load' ? 'Clear load test runs' : 'Clear collection runs'}
        variant="destructive"
        onConfirm={pendingClear === 'load' ? clearRuns : clearCollectionRuns}
      />
    </div>
  );
}

export default RunsPanel;
