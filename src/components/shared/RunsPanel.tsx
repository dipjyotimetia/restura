import { Copy, Download, Gauge, ListChecks, RotateCw, Server, Square, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { MethodChip } from '@/components/ui/spatial';
import { CollectionRunDetail } from '@/features/collections/components/CollectionRunDetail';
import { CollectionRunnerDialog } from '@/features/collections/components/sidebarLazyDialogs';
import type { CollectionRunResult } from '@/features/collections/lib/collectionRunner';
import { renderLoadRunsCsv, renderLoadRunsJson } from '@/features/load-testing/lib/loadRunExport';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { downloadBlob } from '@/lib/shared/file-utils';
import { getElectronAPI, isElectron } from '@/lib/shared/platform';
import { modLabel } from '@/lib/shared/shortcuts';
import { cn } from '@/lib/shared/utils';
import { requestContentKey } from '@/store/lib/requestContentKey';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { type LoadTestRun, useLoadTestStore } from '@/store/useLoadTestStore';
import { useMockStore } from '@/store/useMockStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import type { RequestTab } from '@/types';

function SectionHeader({
  icon,
  title,
  right,
}: {
  icon: React.ReactNode;
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between mb-2">
      <div className="flex items-center gap-1.5 text-sp-11 font-semibold text-muted-foreground">
        {icon}
        {title}
      </div>
      {right}
    </div>
  );
}

function MethodBadge({ method }: { method: string }) {
  return <MethodChip method={method} size="sm" className="shrink-0" />;
}

/**
 * The "Runs" sidebar panel — a dedicated place to observe the desktop mock
 * server (running state, base URL, served routes) and recent load-test results
 * (percentiles + throughput), both of which previously only surfaced
 * transiently (a toast / a modal). Read-only observation plus stop / rerun.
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
  const [comparisonRunId, setComparisonRunId] = useState<string>('');
  const [collectionRerun, setCollectionRerun] = useState<{
    run: CollectionRunResult;
    requestIds: string[];
  } | null>(null);
  const comparisonRun = useMemo(
    () =>
      detailRun && comparisonRunId && comparisonRunId !== detailRun.id
        ? (collectionRuns.find(
            (run) => run.id === comparisonRunId && run.collectionId === detailRun.collectionId
          ) ?? null)
        : null,
    [collectionRuns, comparisonRunId, detailRun]
  );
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

  return (
    <div className="flex flex-col gap-5 text-xs">
      {/* Mock server */}
      <section>
        <SectionHeader
          icon={<Server className="h-3 w-3" />}
          title="Mock server"
          right={
            mockStatus.running ? (
              <button
                type="button"
                onClick={stopMock}
                className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 py-0.5 text-sp-11 text-danger hover:bg-danger/10 transition-colors"
              >
                <Square className="h-3 w-3" /> Stop
              </button>
            ) : undefined
          }
        />
        {!isElectron() ? (
          <p className="text-sp-11 text-sp-muted">Desktop-only feature.</p>
        ) : mockStatus.running ? (
          <div className="space-y-2">
            <button
              type="button"
              onClick={copyUrl}
              className="group flex w-full items-center gap-2 rounded-sp-btn border border-sp-line bg-sp-surface-lo px-2 py-1.5 text-left hover:bg-sp-hover transition-colors"
            >
              <span className="size-1.5 rounded-full bg-success shrink-0 animate-pulse" />
              <span className="font-mono text-sp-11 text-foreground truncate flex-1">
                {mockStatus.baseUrl}
              </span>
              <Copy className="h-3 w-3 text-muted-foreground opacity-0 pointer-coarse:opacity-100 group-hover:opacity-100 transition-opacity" />
            </button>
            <div className="text-sp-11 text-muted-foreground font-mono">
              {mockRoutes.length} route{mockRoutes.length === 1 ? '' : 's'}
            </div>
            {mockRoutes.some((route) => route.stub) && (
              <p className="text-sp-11 text-muted-foreground">
                A route marked stub has no recorded response. Send its request once and start the
                server again to replay the real one.
              </p>
            )}
            <div className="rounded-sp-btn border border-border/40 divide-y divide-border/30 max-h-56 overflow-auto">
              {mockRoutes.map((r, i) => (
                <div
                  key={`${r.method}-${r.path}-${i}`}
                  className="flex items-center gap-2 px-2 py-1"
                >
                  <MethodBadge method={r.method} />
                  <span className="font-mono text-sp-11 text-muted-foreground truncate">
                    {r.path}
                  </span>
                  {r.stub && <span className="ml-auto text-sp-11 text-warning">stub</span>}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-sp-11 text-sp-muted leading-relaxed">
            Not running. Start one from a collection&rsquo;s ⋯ menu &rarr; &ldquo;Start mock
            server&rdquo;.
          </p>
        )}
      </section>

      {/* Collection runs */}
      <section>
        <SectionHeader
          icon={<ListChecks className="h-3 w-3" />}
          title="Collection runs"
          right={
            collectionRuns.length > 0 ? (
              <button
                type="button"
                onClick={() => setPendingClear('collection')}
                className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 py-0.5 text-sp-11 text-muted-foreground hover:bg-sp-hover transition-colors"
              >
                <Trash2 className="h-3 w-3" /> Clear
              </button>
            ) : undefined
          }
        />
        {collectionRuns.length === 0 ? (
          <p className="text-sp-11 text-sp-muted leading-relaxed">
            No runs yet. Run a collection or folder from its context menu.
          </p>
        ) : (
          <div className="space-y-2">
            <label className="block text-sp-11 text-muted-foreground">
              Compare opened run with
              <select
                value={comparisonRunId}
                onChange={(event) => setComparisonRunId(event.target.value)}
                className="mt-1 block h-7 w-full rounded-sp-btn border border-sp-line bg-sp-field focus:outline-none focus-visible:ring-2 focus-visible:ring-sp-accent px-2 text-sp-11"
              >
                <option value="">No comparison</option>
                {collectionRuns.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.scopeName} · {formatRelativeTime(run.startedAt)}
                  </option>
                ))}
              </select>
            </label>
            {collectionRuns.map((run) => {
              const stopped = run.outcome === 'aborted';
              const ok = run.summary.failed === 0;
              return (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => setDetailRun(run)}
                  className="w-full text-left rounded-sp-btn border border-sp-line bg-sp-surface p-2 space-y-1.5 hover:bg-sp-hover transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'size-1.5 rounded-full shrink-0',
                        !ok ? 'bg-danger' : stopped ? 'bg-warning' : 'bg-success'
                      )}
                    />
                    <span
                      className="font-mono text-sp-11 text-foreground truncate flex-1"
                      title={run.scopeName}
                    >
                      {run.scopeName}
                    </span>
                    <span className="text-sp-11 text-muted-foreground">
                      {formatRelativeTime(run.startedAt)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-sp-11 tabular-nums pl-3.5">
                    <span className="text-success">{run.summary.passed} ✓</span>
                    {run.summary.failed > 0 && (
                      <span className="text-danger">{run.summary.failed} ✗</span>
                    )}
                    {run.summary.skipped > 0 && (
                      <span className="text-warning">{run.summary.skipped} skip</span>
                    )}
                    {stopped && <span className="text-warning">Stopped</span>}
                    <span className="text-sp-muted ml-auto">{run.durationMs}ms</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <CollectionRunDetail
        run={detailRun}
        onClose={() => setDetailRun(null)}
        comparisonRun={comparisonRun}
        onRerun={(requestIds) => {
          if (!detailRun || requestIds.length === 0) return;
          setDetailRun(null);
          setCollectionRerun({ run: detailRun, requestIds });
        }}
      />
      <CollectionRunnerDialog
        scope={collectionRerun ? { collectionId: collectionRerun.run.collectionId } : null}
        initialConfig={rerunConfig}
        onClose={() => setCollectionRerun(null)}
      />

      {/* Load tests */}
      <section>
        <SectionHeader
          icon={<Gauge className="h-3 w-3" />}
          title="Load tests"
          right={
            runs.length > 0 ? (
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label="Export load test runs as JSON"
                  onClick={() => downloadBlob(renderLoadRunsJson(runs), 'restura-load-runs.json')}
                  className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 py-0.5 text-sp-11 text-muted-foreground hover:bg-sp-hover transition-colors"
                >
                  <Download className="h-3 w-3" /> JSON
                </button>
                <button
                  type="button"
                  aria-label="Export load test runs as CSV"
                  onClick={() =>
                    downloadBlob(renderLoadRunsCsv(runs), 'restura-load-runs.csv', 'text/csv')
                  }
                  className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 py-0.5 text-sp-11 text-muted-foreground hover:bg-sp-hover transition-colors"
                >
                  <Download className="h-3 w-3" /> CSV
                </button>
                <button
                  type="button"
                  onClick={() => setPendingClear('load')}
                  className="inline-flex items-center gap-1 rounded-sp-chip px-1.5 py-0.5 text-sp-11 text-muted-foreground hover:bg-sp-hover transition-colors"
                >
                  <Trash2 className="h-3 w-3" /> Clear
                </button>
              </div>
            ) : undefined
          }
        />
        {runs.length === 0 ? (
          <p className="text-sp-11 text-sp-muted leading-relaxed">
            No runs since Restura started. Run one from an HTTP request ({modLabel('K')} &rarr;
            &ldquo;Run load test&rdquo;).
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-sp-11 text-sp-muted">
              Kept until you close Restura. Export them to keep them longer.
            </p>
            {runs.map((run) => (
              <div
                key={run.id}
                className="rounded-sp-btn border border-sp-line bg-sp-surface p-2 space-y-1.5"
              >
                <div className="flex items-center gap-2">
                  <MethodBadge method={run.method} />
                  <span
                    className="font-mono text-sp-11 text-foreground truncate flex-1"
                    title={run.url}
                  >
                    {run.url}
                  </span>
                  <button
                    type="button"
                    onClick={() => rerun(run)}
                    aria-label="Re-run load test"
                    className="shrink-0 inline-flex items-center justify-center size-5 rounded-sp-chip text-muted-foreground hover:bg-sp-hover hover:text-foreground transition-colors"
                  >
                    <RotateCw className="h-3 w-3" />
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1 font-mono text-sp-11 text-muted-foreground tabular-nums">
                  <span title="requests/sec">{run.rps.toFixed(0)} rps</span>
                  <span title="p50 latency">
                    p50 {run.stats.count > 0 ? run.stats.p50.toFixed(0) : '–'}
                  </span>
                  <span title="p95 latency">
                    p95 {run.stats.count > 0 ? run.stats.p95.toFixed(0) : '–'}
                  </span>
                  <span title="p99 latency">
                    p99 {run.stats.count > 0 ? run.stats.p99.toFixed(0) : '–'}
                  </span>
                </div>
                <div className="flex items-center justify-between font-mono text-sp-11 text-sp-muted">
                  <span>
                    {run.stats.count + run.stats.errors}
                    {run.stopped && ` of ${run.iterations}`} sent
                    {run.stats.errors > 0 && (
                      <span className="text-warning"> · {run.stats.errors} failed</span>
                    )}
                    {run.stopped && <span className="text-warning"> · stopped</span>}
                  </span>
                  <span>{formatRelativeTime(run.completedAt)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      <ConfirmDialog
        open={pendingClear !== null}
        onOpenChange={(open) => {
          if (!open) setPendingClear(null);
        }}
        title={pendingClear === 'load' ? 'Clear load test runs?' : 'Clear collection runs?'}
        description="Run history and results will be permanently removed."
        confirmText="Clear"
        variant="destructive"
        onConfirm={pendingClear === 'load' ? clearRuns : clearCollectionRuns}
      />
    </div>
  );
}

export default RunsPanel;
