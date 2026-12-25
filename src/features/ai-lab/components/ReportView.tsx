import { ChevronDown, Trash2 } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Floater } from '@/components/ui/spatial';
import { downloadBlob } from '@/lib/shared/file-utils';
import { buildEffortSweep } from '../lib/effortSweep';
import { computeElo, matchErrorText } from '../lib/elo';
import { modelKey } from '../lib/modelOptions';
import { newestFirst } from '../lib/newestFirst';
import { failureNote, REGRESSION_DATASET_NAME, withRegressionCase } from '../lib/regressionCase';
import { runToCsv, runToJson, runToMarkdown } from '../lib/reportExport';
import { dismissAgentReport, useAgentRunLiveStore } from '../run-engine/agentRunService';
import { type AiLabReportEnvelope, adaptEvalRunReport } from '../run-engine/reportEnvelope';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import { useArenaStore } from '../store/useArenaStore';
import { useEvalRunStore } from '../store/useEvalRunStore';
import type { DatasetCase, EvalCellResult, EvalRun } from '../types';
import { AgentReportDetail } from './AgentReportDetail';
import { ArenaLeaderboard } from './ArenaLeaderboard';
import { EffortSweepChart } from './EffortSweepChart';
import { EmptyState } from './EmptyState';
import { ReportMatrix } from './ReportMatrix';
import { ReportRunList } from './ReportRunList';
import {
  judgeCriteria,
  labelForModel,
  ReportSummary,
  statsByModel,
  statsBySplit,
} from './ReportSummary';
import { ShowMore, useShowMore } from './ShowMore';

const fileName = (name: string, fallback: string) =>
  name.replace(/[^a-z0-9-_]+/gi, '_') || fallback;

function ArenaReportDetail({
  report,
  actions,
}: {
  report: Extract<AiLabReportEnvelope, { kind: 'arena' }>;
  actions: ReactNode;
}) {
  const run = report.payload;
  const leaderboard = useMemo(() => computeElo(run.modelKeys, run.matches), [run]);
  const errored = useShowMore(
    run.matches.filter((m) => m.winner === 'error'),
    10
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-sp-14 font-semibold text-sp-text">{report.name}</h2>
        {actions}
      </div>
      <ArenaLeaderboard entries={leaderboard} labels={run.modelLabels} />
      {errored.shown.length > 0 && (
        <section className="space-y-1 text-sp-12">
          <h3 className="sp-label">Failed matches, left out of the ratings</h3>
          {errored.shown.map((m, index) => (
            <p key={`${m.a}-${m.b}-${index}`} className="text-destructive">
              {run.modelLabels[m.a] ?? m.a} against {run.modelLabels[m.b] ?? m.b}
              {m.error ? `: ${matchErrorText(m, run.modelLabels)}` : ''}
            </p>
          ))}
          <ShowMore hidden={errored.hidden} onClick={errored.showMore} />
        </section>
      )}
    </div>
  );
}

export function ReportView() {
  const runs = useEvalRunStore((s) => s.runs);
  const deleteRun = useEvalRunStore((s) => s.deleteRun);
  const deleteArenaRun = useArenaStore((s) => s.deleteRun);
  const datasets = useAiLabStore((s) => s.datasets);
  const runReports = useAiLabStore((s) => s.runReports);
  const liveAgentReport = useAgentRunLiveStore((s) => s.completedReport);
  const removeRunReport = useAiLabStore((s) => s.removeRunReport);
  const upsertDataset = useAiLabStore((s) => s.upsertDataset);
  const saveRegression = (run: EvalRun, cell: EvalCellResult, source: DatasetCase) =>
    saveRegressionCase(source, failureNote(cell, labelForModel(run, modelKey(cell.modelRef))));
  const saveRegressionCase = (source: DatasetCase, note: string) => {
    const existing = Object.values(useAiLabStore.getState().datasets).find(
      (dataset) => dataset.name === REGRESSION_DATASET_NAME
    );
    const next = withRegressionCase(existing, source, note);
    if (!next) {
      toast.info(`This case is already in ${REGRESSION_DATASET_NAME}.`);
      return;
    }
    upsertDataset(next);
    toast.success(`Saved to ${REGRESSION_DATASET_NAME}`);
  };
  const evalSorted = useMemo(() => newestFirst(runs), [runs]);
  const sorted = useMemo(() => {
    const persisted = Object.values(runReports);
    if (liveAgentReport && !runReports[liveAgentReport.id]) persisted.push(liveAgentReport);
    const persistedIds = new Set(persisted.map((report) => report.id));
    return [
      ...persisted,
      ...evalSorted.filter((run) => !persistedIds.has(run.id)).map(adaptEvalRunReport),
    ].sort((left, right) => right.startedAt - left.startedAt);
  }, [evalSorted, liveAgentReport, runReports]);
  // Selection lives in the UI store so "View report" in the Evals tab can hand
  // a run off to us, and so the selection survives tab switches.
  const activeId = useAiLabUiStore((s) => s.reportRunId);
  const setActiveId = useAiLabUiStore((s) => s.setReportRunId);
  const drillCaseId = useAiLabUiStore((s) => s.reportDrillCaseId);
  const setDrillCaseId = useAiLabUiStore((s) => s.setReportDrillCaseId);
  const setTab = useAiLabUiStore((s) => s.setTab);
  const selected =
    (activeId ? sorted.find((report) => report.id === activeId) : undefined) ?? sorted[0];
  const active = selected?.kind === 'eval' ? selected.payload : undefined;
  const { confirm: confirmDelete, DialogComponent: DeleteRunDialog } = useConfirmDialog({
    title: 'Delete report?',
    description: selected ? `"${selected.name}" cannot be restored.` : '',
    confirmText: 'Delete report',
    variant: 'destructive',
  });

  // Previous run of the SAME eval config — enables regression compare.
  const previous = useMemo(() => {
    if (!active) return undefined;
    return evalSorted.find(
      (r) =>
        r.evalConfigId === active.evalConfigId &&
        r.startedAt < active.startedAt &&
        // A sweep's other efforts are not a regression baseline.
        r.effort === active.effort
    );
  }, [active, evalSorted]);

  // One sorted stats list drives both the table rows and the matrix columns
  // (previously the same sort ran twice, once unmemoized in JSX).
  const sortedStats = useMemo(
    () => (active ? statsByModel(active).sort((a, b) => b.passRate - a.passRate) : []),
    [active]
  );
  const prevStatsByKey = useMemo(
    () => new Map(previous ? statsByModel(previous).map((m) => [m.key, m]) : []),
    [previous]
  );
  const splits = useMemo(
    () =>
      active ? statsBySplit(active, active.datasetId ? datasets[active.datasetId] : undefined) : [],
    [active, datasets]
  );
  const sweep = useMemo(
    () => (active ? buildEffortSweep(evalSorted, active.evalConfigId) : undefined),
    [active, evalSorted]
  );
  const criteria = useMemo(() => (active ? judgeCriteria(active) : []), [active]);

  const exportRun = (format: 'csv' | 'json' | 'md') => {
    if (!active) return;
    const name = fileName(active.configName, 'run');
    if (format === 'csv') downloadBlob(runToCsv(active), `${name}.csv`, 'text/csv');
    else if (format === 'json') downloadBlob(runToJson(active), `${name}.json`, 'application/json');
    else downloadBlob(runToMarkdown(active), `${name}.md`, 'text/markdown');
  };

  const exportReport = () => {
    if (!selected) return;
    const name = fileName(selected.name, selected.kind);
    downloadBlob(JSON.stringify(selected, null, 2), `${name}.json`, 'application/json');
  };

  const handleDeleteClick = async () => {
    if (!selected) return;
    if (!(await confirmDelete())) return;
    if (selected.kind === 'eval') deleteRun(selected.id);
    if (selected.kind === 'arena') deleteArenaRun(selected.id);
    if (runReports[selected.id]) await removeRunReport(selected.id);
    // The run that just finished is also held live, and would come straight back.
    if (liveAgentReport?.id === selected.id) dismissAgentReport();
    setActiveId(null); // also clears the drill-down (store invariant)
  };

  if (sorted.length === 0) {
    return (
      <Floater className="h-full">
        <EmptyState
          message="No reports yet."
          action={
            <Button size="sm" onClick={() => setTab('evals')}>
              Set up an eval
            </Button>
          }
        />
      </Floater>
    );
  }

  const actions = (
    <div className="flex shrink-0 items-center gap-1">
      {active ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              Export <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => exportRun('csv')}>CSV</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportRun('json')}>JSON</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportRun('md')}>Markdown</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button variant="outline" size="sm" onClick={exportReport}>
          Export JSON
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Delete report"
        title="Delete report"
        onClick={() => void handleDeleteClick()}
      >
        <Trash2 className="text-destructive" />
      </Button>
    </div>
  );

  return (
    <>
      <ResizableLayout defaultSplit={24} minSplit={18} maxSplit={45} gutter>
        <ReportRunList reports={sorted} selectedId={selected?.id} onSelect={setActiveId} />

        <Floater className="relative min-h-0 flex-1 overflow-auto p-4">
          {selected?.kind === 'agent-suite' ? (
            <AgentReportDetail
              key={selected.id}
              report={selected}
              actions={actions}
              onSaveRegression={(source) => saveRegressionCase(source, source.reference ?? '')}
            />
          ) : selected?.kind === 'arena' ? (
            <ArenaReportDetail key={selected.id} report={selected} actions={actions} />
          ) : active ? (
            <ReportSummary
              run={active}
              stats={sortedStats}
              previousStatsByKey={prevStatsByKey}
              criteria={criteria}
              splits={splits}
              hasPreviousRun={Boolean(previous)}
              actions={actions}
            >
              <ReportMatrix
                key={active.id}
                run={active}
                dataset={active.datasetId ? datasets[active.datasetId] : undefined}
                stats={sortedStats}
                drillCaseId={drillCaseId}
                onDrillCaseChange={setDrillCaseId}
                onSaveRegression={(cell, source) => saveRegression(active, cell, source)}
              />
              {sweep && <EffortSweepChart sweep={sweep} />}
            </ReportSummary>
          ) : null}
        </Floater>
      </ResizableLayout>

      <DeleteRunDialog />
    </>
  );
}
