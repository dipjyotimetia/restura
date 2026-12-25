import { AlertTriangle, Play, Square, Trash2, Trophy } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Floater, Stepper } from '@/components/ui/spatial';
import { Textarea } from '@/components/ui/textarea';
import { formatRelativeTime } from '@/lib/shared/console-format';
import { useArenaRun } from '../hooks/useArenaRun';
import { useModelSelection } from '../hooks/useModelSelection';
import { casePrompt } from '../lib/arenaRunner';
import { estimateArenaCost, formatCostEstimate } from '../lib/costEstimate';
import { computeElo, matchErrorText, unsettledPairs, winRateMatrix } from '../lib/elo';
import { newestFirst } from '../lib/newestFirst';
import { plural } from '../lib/plural';
import { METRIC_HELP } from '../lib/reliabilityFormat';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import { useArenaStore } from '../store/useArenaStore';
import type { ModelRef } from '../types';
import { EmptyState } from './EmptyState';
import { ModelChecklist } from './ModelChecklist';
import { StatusChip } from './StatusChip';

/**
 * Background tint for a win-rate cell: green above 50%, red below, intensity
 * scaled by the distance from even. Low alpha so it works on light and dark
 * surfaces; the number stays the primary signal.
 */
function winRateTint(rate: number): string {
  const intensity = Math.min(1, Math.abs(rate - 0.5) * 2);
  const percent = (32 * intensity).toFixed(1);
  // The success / danger tokens, to match the pass/fail palette used elsewhere.
  const token = rate >= 0.5 ? 'var(--color-success)' : 'var(--color-danger)';
  return `color-mix(in srgb, ${token} ${percent}%, transparent)`;
}

export function Arena() {
  const providers = useAiLabStore((s) => s.providers);
  const datasets = useAiLabStore((s) => s.datasets);
  const runs = useArenaStore((s) => s.runs);
  const deleteRun = useArenaStore((s) => s.deleteRun);
  const {
    running,
    progress,
    error,
    persistenceError,
    lastRunId,
    pendingReport,
    start,
    stop,
    retrySave,
    dismissPendingReport,
  } = useArenaRun();
  const removeRunReport = useAiLabStore((s) => s.removeRunReport);

  // Config draft + viewed-run selection live in the session UI store so tab
  // switches don't reset them.
  const draft = useAiLabUiStore((s) => s.arenaDraft);
  const patchDraft = useAiLabUiStore((s) => s.patchArenaDraft);
  const arenaRunId = useAiLabUiStore((s) => s.arenaRunId);
  const setArenaRunId = useAiLabUiStore((s) => s.setArenaRunId);
  const setTab = useAiLabUiStore((s) => s.setTab);

  const onSelectionChange = useCallback(
    (sel: string[]) => patchDraft({ selected: sel }),
    [patchDraft]
  );
  const { modelOptions, checklistEntries, selectedSet, toggle, setSelected } = useModelSelection(
    providers,
    draft.selected,
    onSelectionChange
  );

  const run = () => {
    const chosen = modelOptions.filter((m) => selectedSet.has(m.key));
    const judge = modelOptions.find((m) => m.key === draft.judgeKey);
    const dataset = datasets[draft.datasetId];
    if (!dataset || chosen.length < 2 || !judge) return;
    const models: ModelRef[] = chosen.map((m) => ({ providerConfigId: m.cfg.id, model: m.model }));
    const modelLabels = Object.fromEntries(chosen.map((m) => [m.key, m.label]));
    setArenaRunId(null); // follow the new run
    start({
      datasetId: draft.datasetId,
      datasetName: dataset.name,
      models,
      modelLabels,
      judgeModel: { providerConfigId: judge.cfg.id, model: judge.model },
      concurrency: draft.concurrency,
      ...(draft.system.trim() ? { system: draft.system.trim() } : {}),
      ...(draft.sendUnredactedToCloud ? { sendUnredactedToCloud: true } : {}),
    });
  };

  const sortedRuns = useMemo(() => newestFirst(runs), [runs]);

  // Explicit selection wins; otherwise the in-progress/latest run.
  const activeRun = useMemo(() => {
    if (arenaRunId && runs[arenaRunId]) return runs[arenaRunId];
    if (lastRunId && runs[lastRunId]) return runs[lastRunId];
    return sortedRuns[0];
  }, [runs, sortedRuns, arenaRunId, lastRunId]);

  const { confirm: confirmDeleteRun, DialogComponent: DeleteRunDialog } = useConfirmDialog({
    title: 'Delete arena run',
    description: activeRun
      ? `Delete the "${activeRun.datasetName}" arena run (${plural(activeRun.matches.length, 'match', 'matches')})? This cannot be undone.`
      : '',
    confirmText: 'Delete',
    variant: 'destructive',
  });

  const handleDeleteRun = async () => {
    if (!activeRun) return;
    if (!(await confirmDeleteRun())) return;
    deleteRun(activeRun.id);
    // The Reports tab holds a copy of the same run; delete both together.
    if (useAiLabStore.getState().runReports[activeRun.id]) await removeRunReport(activeRun.id);
    setArenaRunId(null);
  };

  // Errored matches are listed, not scored: they never reach the leaderboard.
  const erroredMatches = useMemo(
    () => activeRun?.matches.filter((m) => m.winner === 'error') ?? [],
    [activeRun]
  );
  const scoredMatchCount = (activeRun?.matches.length ?? 0) - erroredMatches.length;

  const leaderboard = useMemo(() => {
    if (!activeRun) return [];
    return computeElo(activeRun.modelKeys, activeRun.matches);
  }, [activeRun]);

  const matrix = useMemo(() => {
    if (!activeRun) return null;
    return winRateMatrix(activeRun.modelKeys, activeRun.matches);
  }, [activeRun]);

  const casesWithoutPrompt =
    datasets[draft.datasetId]?.cases.filter((c) => casePrompt(c.vars) === undefined).length ?? 0;
  const judgeIsContestant = !!draft.judgeKey && selectedSet.has(draft.judgeKey);
  // Same rule as Evals (judgePolicy): a judge never grades its own answers.
  const canRun =
    !!draft.datasetId &&
    selectedSet.size >= 2 &&
    !!draft.judgeKey &&
    !judgeIsContestant &&
    !running;
  const costEstimate = useMemo(() => {
    const dataset = datasets[draft.datasetId];
    if (!dataset || selectedSet.size < 2) return null;
    const judge = modelOptions.find((m) => m.key === draft.judgeKey);
    return estimateArenaCost({
      system: draft.system,
      cases: dataset.cases,
      models: modelOptions
        .filter((m) => selectedSet.has(m.key))
        .map((m) => ({ providerConfigId: m.cfg.id, model: m.model })),
      judge: judge ? { providerConfigId: judge.cfg.id, model: judge.model } : undefined,
      providers,
    });
  }, [
    datasets,
    draft.datasetId,
    draft.judgeKey,
    draft.system,
    modelOptions,
    selectedSet,
    providers,
  ]);
  const estimatedMatches = (() => {
    const cases = datasets[draft.datasetId]?.cases.length ?? 0;
    return cases * ((selectedSet.size * (selectedSet.size - 1)) / 2);
  })();
  const runDisabledReason = !draft.datasetId
    ? 'Pick a dataset.'
    : selectedSet.size < 2
      ? 'Select at least two contestant models.'
      : !draft.judgeKey
        ? 'Pick a judge model.'
        : judgeIsContestant
          ? 'The judge is also a contestant. Pick a judge that is not competing.'
          : null;

  return (
    <>
      <ResizableLayout defaultSplit={34} minSplit={24} maxSplit={55} gutter>
        {/* Config pane. */}
        <Floater className="relative mr-3 flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 [&>*]:shrink-0">
          <div className="space-y-1.5">
            <Label htmlFor="arena-dataset" className="sp-label">
              Dataset
            </Label>
            <Select value={draft.datasetId} onValueChange={(v) => patchDraft({ datasetId: v })}>
              <SelectTrigger id="arena-dataset">
                <SelectValue placeholder="Select a dataset" />
              </SelectTrigger>
              <SelectContent>
                {Object.values(datasets).map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name} ({d.cases.length})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-sp-11 text-sp-dim">
              Each case&apos;s <code>prompt</code>, <code>input</code> or <code>question</code>{' '}
              variable is sent to every model.
            </p>
            {casesWithoutPrompt > 0 && (
              <p role="alert" className="flex items-start gap-1.5 text-sp-11 text-warning">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                {plural(casesWithoutPrompt, 'case')} of this dataset{' '}
                {casesWithoutPrompt === 1 ? 'has' : 'have'} none of these. The models would be sent
                the variables as JSON text, with no question.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <span className="sp-label">Contestants (≥ 2)</span>
            <p className="text-sp-11 text-sp-dim">
              The models that compete: each answers every case, and the judge picks a winner per
              pair.
            </p>
            <ModelChecklist
              models={checklistEntries}
              selected={selectedSet}
              onToggle={toggle}
              onChangeSelected={setSelected}
              emptyText="No models are ready to compete."
              emptyAction={
                <Button variant="outline" size="sm" onClick={() => setTab('providers')}>
                  Open Models
                </Button>
              }
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="arena-judge" className="sp-label">
              Judge model
            </Label>
            <Select value={draft.judgeKey} onValueChange={(v) => patchDraft({ judgeKey: v })}>
              <SelectTrigger id="arena-judge">
                <SelectValue placeholder="Select a judge" />
              </SelectTrigger>
              <SelectContent>
                {modelOptions.map((m) => (
                  <SelectItem key={m.key} value={m.key}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {judgeIsContestant && (
              <p className="flex items-start gap-1.5 text-sp-11 text-destructive">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                The judge is also a contestant. Models tend to prefer their own answers, so Arena
                and Evals both refuse a judge that is being tested. Pick a different judge.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="arena-system" className="sp-label">
              System prompt (optional)
            </Label>
            <Textarea
              id="arena-system"
              value={draft.system}
              onChange={(e) => patchDraft({ system: e.target.value })}
              rows={2}
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <span className="sp-label">Concurrency</span>
              <Stepper
                value={draft.concurrency}
                onChange={(v) => patchDraft({ concurrency: v })}
                min={1}
                max={16}
                ariaLabel="Concurrency"
              />
            </div>
            <p className="text-sp-11 text-sp-dim">
              Parallel model calls — lower it if your provider rate-limits.
            </p>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id="arena-send-unredacted"
              className="mt-px"
              data-testid="arena-send-unredacted"
              checked={draft.sendUnredactedToCloud === true}
              onCheckedChange={(checked) => patchDraft({ sendUnredactedToCloud: checked === true })}
            />
            <div className="space-y-0.5">
              <Label
                htmlFor="arena-send-unredacted"
                className="block leading-4 text-sp-12 text-sp-text"
              >
                Send unredacted to cloud providers
              </Label>
              <p className="text-sp-11 text-sp-dim">
                Off by default: calls (contestants and judge) are refused if a case still contains a
                secret. Providers on this machine or your LAN are not checked; a local-kind provider
                at a public host is.
              </p>
            </div>
          </div>
          {estimatedMatches > 0 && (
            <div className="flex items-center justify-between rounded-sp-btn bg-sp-surface-lo px-3 py-2 text-sp-11">
              <span
                className="text-sp-muted"
                title="Every contestant is compared with every other contestant on each case"
              >
                Planned round robin
                <span className="block text-sp-11 text-sp-dim">
                  Every pair of models, on every case
                </span>
              </span>
              <span className="font-medium tabular-nums text-sp-text">
                {plural(estimatedMatches, 'judged match', 'judged matches')}
              </span>
            </div>
          )}
          {costEstimate && (
            <p className="text-sp-11 text-sp-muted" data-testid="arena-cost-estimate">
              Estimated cost: {formatCostEstimate(costEstimate)}
            </p>
          )}
          {running ? (
            <Button variant="destructive" size="cta" onClick={stop} className="w-full">
              <Square className="h-3.5 w-3.5" /> Stop
            </Button>
          ) : (
            <Button variant="cta" size="cta" onClick={run} disabled={!canRun} className="w-full">
              <Play className="h-3.5 w-3.5" /> Run arena
            </Button>
          )}
          {!running && runDisabledReason && (
            <p className="text-sp-11 text-sp-muted">{runDisabledReason}</p>
          )}
          {progress && (
            <div className="flex items-center justify-between gap-2">
              <StatusChip state={progress.phase === 'done' ? 'done' : 'running'} />
              <span className="text-sp-12 text-sp-muted">
                {progress.phase === 'generating'
                  ? 'Generating answers'
                  : progress.phase === 'judging'
                    ? 'Judging pairs'
                    : 'Done'}{' '}
                · {progress.completed}/{progress.total}
              </span>
            </div>
          )}
          {error && <p className="text-sp-12 text-destructive">{error}</p>}
          {persistenceError && <p className="text-sp-12 text-sp-muted">{persistenceError}</p>}
          {pendingReport && !running && (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void retrySave()}>
                Retry report save
              </Button>
              <Button
                variant="ghost"
                size="sm"
                title="Discard the unsaved report so you can start a new run"
                onClick={dismissPendingReport}
              >
                Discard report
              </Button>
            </div>
          )}
        </Floater>

        {/* Leaderboard + matrix. */}
        <Floater className="relative min-h-0 flex-1 overflow-auto p-4">
          {sortedRuns.length > 0 && (
            <div className="mb-4 flex items-center gap-1.5">
              <Select value={activeRun?.id ?? ''} onValueChange={(id) => setArenaRunId(id || null)}>
                <SelectTrigger className="w-72" aria-label="Arena run">
                  <SelectValue placeholder="Select a run…" />
                </SelectTrigger>
                <SelectContent>
                  {sortedRuns.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.datasetName} · {plural(r.modelKeys.length, 'model')} ·{' '}
                      {formatRelativeTime(r.startedAt)}
                      {r.status !== 'done' ? ` · ${r.interrupted ? 'interrupted' : r.status}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {activeRun && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Delete arena run"
                  title="Delete arena run"
                  onClick={() => void handleDeleteRun()}
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              )}
            </div>
          )}
          {activeRun && leaderboard.length > 0 ? (
            <div className="space-y-5">
              <div>
                <h3 className="sp-label mb-2">
                  Leaderboard — {activeRun.datasetName} (
                  {plural(scoredMatchCount, 'scored match', 'scored matches')})
                </h3>
                {erroredMatches.length > 0 && (
                  <div
                    role="alert"
                    className="mb-3 rounded-sp-btn border border-destructive/40 bg-sp-surface-lo px-3 py-2 text-sp-12"
                  >
                    <p className="flex items-center gap-1.5 font-medium text-destructive">
                      <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                      {plural(erroredMatches.length, 'match', 'matches')} errored and{' '}
                      {erroredMatches.length === 1 ? 'is' : 'are'} excluded from the ratings
                    </p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sp-11 text-sp-muted">
                      {[
                        ...new Set(
                          erroredMatches.map((m) => matchErrorText(m, activeRun.modelLabels))
                        ),
                      ]
                        .slice(0, 3)
                        .map((message) => (
                          <li key={message} className="break-words">
                            {message}
                          </li>
                        ))}
                    </ul>
                  </div>
                )}
                <table className="w-full text-sp-12">
                  <thead>
                    <tr className="border-b border-sp-line text-left text-sp-11 text-sp-muted">
                      <th className="py-2 pr-3 font-medium">#</th>
                      <th className="py-2 pr-3 font-medium">Model</th>
                      <th className="py-2 pr-3 text-right font-medium">
                        <abbr title={METRIC_HELP.elo} className="cursor-help no-underline">
                          Rating
                        </abbr>
                      </th>
                      <th className="py-2 pr-3 text-right font-medium">95% range</th>
                      <th className="py-2 pr-3 text-right font-medium">W</th>
                      <th className="py-2 pr-3 text-right font-medium">L</th>
                      <th className="py-2 pr-3 text-right font-medium">T</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((e, i) => (
                      <tr
                        key={e.key}
                        className="border-b border-sp-line transition-colors hover:bg-sp-hover"
                      >
                        <td className="py-2 pr-3 tabular-nums text-sp-muted">
                          {e.games > 0 ? i + 1 : '—'}
                        </td>
                        <td className="py-2 pr-3 truncate text-sp-text">
                          {activeRun.modelLabels[e.key] ?? e.key}
                        </td>
                        <td className="py-2 pr-3 text-right font-medium tabular-nums text-sp-text">
                          {e.games > 0 ? e.rating : 'not rated'}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums text-sp-muted">
                          {e.games > 0 ? `${e.ciLow}–${e.ciHigh}` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{e.wins}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{e.losses}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{e.ties}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <UnsettledHint pairs={unsettledPairs(leaderboard)} labels={activeRun.modelLabels} />
              </div>

              {matrix && (
                <div>
                  <h3 className="sp-label mb-2">Win-rate (row vs column)</h3>
                  <div className="overflow-auto">
                    <table className="border-separate border-spacing-0.5 text-sp-11">
                      <thead>
                        <tr>
                          <th className="p-1.5" aria-label="Model" />
                          {activeRun.modelKeys.map((k) => (
                            <th key={k} className="max-w-[7rem] truncate p-1.5 text-sp-muted">
                              {activeRun.modelLabels[k] ?? k}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeRun.modelKeys.map((r) => (
                          <tr key={r}>
                            <td className="max-w-[7rem] truncate p-1.5 text-sp-muted">
                              {activeRun.modelLabels[r] ?? r}
                            </td>
                            {activeRun.modelKeys.map((c) => {
                              const cell = matrix[r]?.[c];
                              const rate = cell?.rate;
                              return (
                                <td
                                  key={c}
                                  className="rounded-sp-chip px-2.5 py-1.5 text-center tabular-nums"
                                  style={
                                    r !== c && rate !== null && rate !== undefined
                                      ? { backgroundColor: winRateTint(rate) }
                                      : undefined
                                  }
                                >
                                  {r === c ? (
                                    <span className="text-sp-dim">—</span>
                                  ) : rate === null || rate === undefined ? (
                                    <span className="text-sp-dim">·</span>
                                  ) : (
                                    `${Math.round(rate * 100)}%`
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              fill
              icon={Trophy}
              message="Pick a dataset, two or more contestant models, and a judge, then run a round-robin to rank them with a 95% range for each rating."
            />
          )}
        </Floater>
      </ResizableLayout>

      <DeleteRunDialog />
    </>
  );
}

/** Says which adjacent ranks a few more matches could swap, and roughly how many. */
function UnsettledHint({
  pairs,
  labels,
}: {
  pairs: ReturnType<typeof unsettledPairs>;
  labels: Record<string, string>;
}) {
  if (pairs.length === 0) return null;
  return (
    <div
      role="note"
      className="mt-2 rounded-sp-btn bg-sp-surface-lo px-3 py-2 text-sp-12 text-sp-muted"
    >
      <p className="font-medium text-sp-text">Needs more matches</p>
      <ul className="mt-1 list-disc pl-4">
        {pairs.map((p) => (
          <li key={`${p.higher}|${p.lower}`}>
            {labels[p.higher] ?? p.higher} and {labels[p.lower] ?? p.lower} have overlapping 95%
            ranges, so their order is not settled.{' '}
            {p.moreGames === undefined
              ? 'They are tied so far.'
              : `About ${p.moreGames} more ${p.moreGames === 1 ? 'game' : 'games'} each should separate them if the gap holds.`}
          </li>
        ))}
      </ul>
    </div>
  );
}
