import { batchBlocker } from '@shared/ai-lab/evalCore';
import { buildEvalFile } from '@shared/ai-lab/evalFile';
import { selfJudgingScorer } from '@shared/ai-lab/judgePolicy';
import { blankScorerField } from '@shared/ai-lab/scorers';
import type { ReasoningEffort } from '@shared/protocol/ai/types';
import { memo, useCallback, useMemo } from 'react';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/components/shared/ConfirmDialog';
import ResizableLayout from '@/components/shared/ResizableLayout';
import { Floater } from '@/components/ui/spatial';
import { downloadBlob } from '@/lib/shared/file-utils';
import { useCmdEnterRun } from '../hooks/useCmdEnterRun';
import { useEvalRun } from '../hooks/useEvalRun';
import { useModelSelection } from '../hooks/useModelSelection';
import { estimateEvalCost } from '../lib/costEstimate';
import { sweepEffortsFor } from '../lib/effortSweep';
import { draftFromConfig, evalConfigFromDraft } from '../lib/evalDraft';
import { modelKey } from '../lib/modelOptions';
import { useAiLabStore } from '../store/useAiLabStore';
import { useAiLabUiStore } from '../store/useAiLabUiStore';
import type { EvalCellResult, EvalConfig, ModelRef, ScorerConfig } from '../types';
import { BatchModeToggle } from './BatchModeToggle';
import { EvalDraftEditor } from './EvalDraftEditor';
import { EvalRunControls } from './EvalRunControls';
import { EvalToolsEditor } from './EvalToolsEditor';
import { EffortSelect } from './GenerationOptions';
import { SCORER_LABEL, ScorerEditor } from './ScorerEditor';
import { ShowMore, useShowMore } from './ShowMore';
import { VerdictChip } from './VerdictChip';

const selfJudgingReason = (scorer: { kind: 'judge' | 'pairwise'; judgeModel: ModelRef }) =>
  `The ${SCORER_LABEL[scorer.kind]} scorer uses ${scorer.judgeModel.model} as the judge, which is also being tested. Pick a different judge.`;

export function EvalBuilder() {
  const providers = useAiLabStore((state) => state.providers);
  const datasets = useAiLabStore((state) => state.datasets);
  const evalConfigs = useAiLabStore((state) => state.evalConfigs);
  const prompts = useAiLabStore((state) => state.prompts);
  const upsertPrompt = useAiLabStore((state) => state.upsertPrompt);
  const upsertEvalConfig = useAiLabStore((state) => state.upsertEvalConfig);
  const removeEvalConfig = useAiLabStore((state) => state.removeEvalConfig);
  const {
    running,
    progress,
    error,
    persistenceError,
    lastRunId,
    pendingReport,
    start,
    startSweep,
    sweepRemaining,
    stop,
    retrySave,
  } = useEvalRun();

  // The whole builder form is a session-scoped draft: sub-tabs unmount on
  // switch and losing five configured scorers to a glance at Datasets was the
  // single worst trap in this tab.
  const draft = useAiLabUiStore((state) => state.evalDraft);
  const patchDraft = useAiLabUiStore((state) => state.patchEvalDraft);
  const setDraft = useAiLabUiStore((state) => state.setEvalDraft);
  const newDraft = useAiLabUiStore((state) => state.newEvalDraft);
  const openReport = useAiLabUiStore((state) => state.openReport);
  const setTab = useAiLabUiStore((state) => state.setTab);

  // The saved config this draft points at, if it still exists (drives the
  // Select value, the delete affordance, and the confirm copy).
  const savedConfig = evalConfigs[draft.configId];
  const { confirm: confirmDeleteConfig, DialogComponent: DeleteConfigDialog } = useConfirmDialog({
    title: `Delete "${savedConfig?.name ?? draft.name}"?`,
    description: 'Its past runs stay in Reports.',
    confirmText: 'Delete eval',
    variant: 'destructive',
  });

  const onSelectionChange = useCallback(
    (selected: string[]) => patchDraft({ selected }),
    [patchDraft]
  );
  const { modelOptions, checklistEntries, selectedSet, toggle, setSelected } = useModelSelection(
    providers,
    draft.selected,
    onSelectionChange
  );
  const scorers = draft.scorers;
  const setScorers = (next: ScorerConfig[]) => patchDraft({ scorers: next });
  const savedConfigs = useMemo(
    () => Object.values(evalConfigs).sort((a, b) => b.updatedAt - a.updatedAt),
    [evalConfigs]
  );
  const firstModelRef = modelOptions[0]
    ? { providerConfigId: modelOptions[0].cfg.id, model: modelOptions[0].model }
    : undefined;

  /** Populate the draft from a saved eval config (prompt text included). */
  const loadConfig = (config: EvalConfig) =>
    setDraft(draftFromConfig(config, prompts[config.promptId]));

  const deleteConfig = async () => {
    if (!savedConfig || !(await confirmDeleteConfig())) return;
    removeEvalConfig(draft.configId);
    newDraft();
  };

  // Judge and pairwise scorers carry their own judge model. An unset value
  // must be rejected here rather than becoming a per-cell judge-call error.
  const unconfiguredJudgeScorer = scorers.find(
    (scorer) =>
      (scorer.kind === 'judge' || scorer.kind === 'pairwise') &&
      (!scorer.judgeModel.providerConfigId || !scorer.judgeModel.model)
  );
  const blankScorer = scorers.find((scorer) => blankScorerField(scorer));
  const blankScorerReason = blankScorer
    ? `Enter ${blankScorerField(blankScorer)} for the ${SCORER_LABEL[blankScorer.kind]} scorer.`
    : null;
  // A judge must not be a model under test: it would grade its own output. Refuse
  // here with one message rather than failing every cell.
  const selectedModelRefs = useMemo<ModelRef[]>(
    () =>
      modelOptions
        .filter((model) => selectedSet.has(model.key))
        .map((model) => ({ providerConfigId: model.cfg.id, model: model.model })),
    [modelOptions, selectedSet]
  );
  const selfJudging = selfJudgingScorer(scorers, selectedModelRefs);
  const costEstimate = useMemo(() => {
    const dataset = datasets[draft.datasetId];
    if (!dataset || selectedModelRefs.length === 0) return null;
    const judgeModels = scorers.flatMap((scorer) =>
      (scorer.kind === 'judge' || scorer.kind === 'pairwise') && scorer.judgeModel.model
        ? [scorer.judgeModel]
        : []
    );
    return estimateEvalCost({
      prompt: { system: draft.system, user: draft.user },
      cases: dataset.cases,
      models: selectedModelRefs,
      judgeModels,
      providers,
      batch: draft.batch === true,
    });
  }, [
    datasets,
    draft.datasetId,
    draft.system,
    draft.user,
    draft.batch,
    selectedModelRefs,
    scorers,
    providers,
  ]);

  const sweepEffort = () => {
    const efforts = sweepEffortsFor(
      selectedModelRefs.map((ref) => providers[ref.providerConfigId]?.provider)
    );
    if (efforts.length === 0) {
      toast.error('None of the selected models has an effort setting.');
      return;
    }
    run(efforts);
  };

  /** Reached only while Run is enabled, so `runDisabledReason` needs no second check. */
  const run = (efforts?: readonly ReasoningEffort[]) => {
    const blocked = draft.batch ? batchBlocker(scorers) : null;
    if (blocked) {
      toast.error(blocked);
      return;
    }
    const promptId = upsertPrompt({
      // Same eval, same prompt record: a new one per run was never cleaned up.
      ...(savedConfig ? { id: savedConfig.promptId } : {}),
      name: `${draft.name} prompt`,
      system: draft.system,
      user: draft.user,
    });
    const config = evalConfigFromDraft(draft, {
      promptId,
      models: selectedModelRefs,
      now: Date.now(),
    });
    upsertEvalConfig(config);
    if (efforts) startSweep(config, efforts);
    else start(config);
  };

  /**
   * Download the draft as a `restura.eval` file for `restura eval run` in CI.
   * Keys stay in the keychain: the file names an env variable per endpoint.
   */
  const exportForCli = () => {
    const dataset = datasets[draft.datasetId];
    if (!dataset) {
      toast.error('Pick a dataset.');
      return;
    }
    try {
      const config = evalConfigFromDraft(draft, {
        promptId: '',
        models: selectedModelRefs,
        now: Date.now(),
      });
      const file = buildEvalFile({
        name: config.name,
        prompt: { system: draft.system, user: draft.user },
        dataset,
        models: config.models,
        scorers: config.scorers,
        concurrency: config.concurrency,
        ...(config.passThreshold !== undefined ? { passThreshold: config.passThreshold } : {}),
        ...(config.tools ? { tools: config.tools } : {}),
        ...(config.target ? { target: config.target } : {}),
        ...(config.effort ? { effort: config.effort } : {}),
        ...(config.batch ? { batch: true } : {}),
        providers: Object.fromEntries(
          Object.values(providers).map((cfg) => [
            cfg.id,
            {
              provider: cfg.provider,
              label: cfg.label,
              ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
            },
          ])
        ),
      });
      const safe = config.name.replace(/[^a-z0-9-_]+/gi, '_');
      downloadBlob(`${JSON.stringify(file, null, 2)}\n`, `${safe}.eval.json`, 'application/json');
      toast.success(`Exported. Run it with: restura eval run ${safe}.eval.json`);
    } catch (cause) {
      toast.error(`Export failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  };

  const passCount = useMemo(
    () => progress?.cells.reduce((count, cell) => count + (cell.passed ? 1 : 0), 0) ?? 0,
    [progress]
  );
  const runDisabledReason = !draft.datasetId
    ? 'Pick a dataset.'
    : selectedModelRefs.length === 0
      ? 'Select at least one model.'
      : unconfiguredJudgeScorer
        ? `Pick a judge model for the ${SCORER_LABEL[unconfiguredJudgeScorer.kind]} scorer.`
        : (blankScorerReason ?? (selfJudging ? selfJudgingReason(selfJudging) : null));

  useCmdEnterRun(() => {
    if (runDisabledReason === null && !running) run();
  });

  const labelByModel = useMemo(
    () => Object.fromEntries(modelOptions.map((model) => [model.key, model.label])),
    [modelOptions]
  );

  return (
    <>
      <ResizableLayout defaultSplit={34} minSplit={24} maxSplit={55} gutter>
        <Floater className="relative mr-3 min-h-0 flex-1 overflow-auto p-4">
          <EvalDraftEditor
            draft={draft}
            savedConfig={savedConfig}
            savedConfigs={savedConfigs}
            evalConfigs={evalConfigs}
            datasets={datasets}
            checklistEntries={checklistEntries}
            selectedSet={selectedSet}
            onPatchDraft={patchDraft}
            onLoadConfig={loadConfig}
            onNew={newDraft}
            onDelete={() => void deleteConfig()}
            onToggleModel={toggle}
            onChangeSelectedModels={setSelected}
            onOpenModels={() => setTab('providers')}
          />
          <EvalRunControls
            running={running}
            progress={progress}
            error={error}
            persistenceError={persistenceError}
            lastRunId={lastRunId}
            hasPendingReport={!!pendingReport}
            passCount={passCount}
            runDisabledReason={runDisabledReason}
            costEstimate={costEstimate}
            onRun={() => run()}
            onSweepEffort={sweepEffort}
            sweepRemaining={sweepRemaining}
            onExportForCli={exportForCli}
            onStop={stop}
            onRetrySave={() => void retrySave()}
            onOpenReport={openReport}
          />
        </Floater>
        <Floater className="relative flex min-h-0 flex-1 flex-col gap-8 overflow-auto p-4 [&>*]:shrink-0">
          <div>
            <ScorerEditor
              scorers={scorers}
              modelOptions={modelOptions}
              firstModelRef={firstModelRef}
              onChange={setScorers}
            />
          </div>
          <EvalToolsEditor
            tools={draft.tools}
            required={scorers.some((scorer) => scorer.kind === 'tool-call')}
            onChange={(tools) => patchDraft({ tools })}
          />
          <div className="space-y-4">
            <EffortSelect
              id="eval-effort"
              effort={draft.effort ?? ''}
              onChange={(effort) => patchDraft({ effort })}
            />
            <BatchModeToggle
              checked={draft.batch === true}
              blocker={batchBlocker(scorers)}
              models={selectedModelRefs}
              providers={providers}
              onChange={(batch) => patchDraft({ batch })}
            />
          </div>
          {progress && progress.cells.length > 0 && (
            <LiveResults cells={progress.cells} labelByModel={labelByModel} />
          )}
        </Floater>
      </ResizableLayout>
      <DeleteConfigDialog />
    </>
  );
}

/** Results in the order they come in. The report has them all in dataset order. */
function LiveResults({
  cells,
  labelByModel,
}: {
  cells: EvalCellResult[];
  labelByModel: Record<string, string>;
}) {
  const { shown, hidden, showMore } = useShowMore(cells, 12);
  return (
    <section aria-label="Live results" className="space-y-3">
      <h3 className="sp-label">Live results</h3>
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
        {shown.map((cell) => {
          const key = modelKey(cell.modelRef);
          return (
            <LiveCellCard
              key={`${cell.caseId}:${key}`}
              cell={cell}
              label={labelByModel[key] ?? cell.modelRef.model}
            />
          );
        })}
      </div>
      <ShowMore hidden={hidden} onClick={showMore} />
    </section>
  );
}

/**
 * One live-result card. Memoized because the grid re-renders every progress
 * tick with ALL completed cells — without this, C completed cells cost O(C²)
 * card renders over a run. Cell objects are append-only (the runner never
 * mutates completed entries), so memo comparison is safe and effective.
 */
const LiveCellCard = memo(function LiveCellCard({
  cell,
  label,
}: {
  cell: EvalCellResult;
  label: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-sp-card bg-sp-surface-lo p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-sp-12 font-medium text-sp-text">{label}</span>
        <VerdictChip passed={cell.passed} notEvaluated={cell.notEvaluated} />
      </div>
      <div className="max-h-28 overflow-auto whitespace-pre-wrap text-sp-12 text-sp-text">
        {cell.error ? (
          <span className="text-destructive">{cell.error}</span>
        ) : (
          cell.output || <span className="text-sp-muted">Empty</span>
        )}
      </div>
    </div>
  );
});
