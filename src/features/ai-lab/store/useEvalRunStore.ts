import type { ReasoningEffort } from '@shared/protocol/ai/types';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { debouncedStorage } from '@/lib/shared/debouncedStorage';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { EvalRunStateSchema } from '@/lib/shared/store-validators';
import { newestFirst } from '../lib/newestFirst';
import type { EvalCellResult, EvalRun, EvalRunStatus } from '../types';
import { partitionRecords, quarantineInvalid } from './quarantine';

/** Keep run history bounded — evals can be large and we re-encrypt the lot on write. */
const MAX_RUNS = 50;

interface PersistedEvalRunState {
  runs: Record<string, EvalRun>;
}

interface EvalRunState extends PersistedEvalRunState {
  startRun: (init: {
    evalConfigId: string;
    configName: string;
    totalCells: number;
    datasetId?: string;
    datasetName?: string;
    modelLabels?: Record<string, string>;
    passThreshold?: number;
    effort?: ReasoningEffort;
    batched?: boolean;
  }) => string;
  /** Single-cell convenience over addCells. */
  addCell: (runId: string, cell: EvalCellResult) => void;
  /** Append a batch in one update — one array copy + one notification. */
  addCells: (runId: string, cells: EvalCellResult[]) => void;
  finishRun: (runId: string, status: EvalRunStatus) => void;
  deleteRun: (id: string) => void;
  /** Runs sorted newest-first. */
  listRuns: () => EvalRun[];
}

const DEFAULT_STATE: PersistedEvalRunState = { runs: {} };

/**
 * Storage budget for one run's model outputs. Cells themselves are never
 * dropped — scores, pass flags, latency and cost all survive, so pass rates and
 * reports stay correct after a reload — only the free text is clipped, and only
 * in the persisted copy (the in-memory run keeps full outputs until reload).
 *
 * Why these numbers: a cell is ~300 B without its text, but an LLM output can
 * be tens of KB, and 500 cases × 10 models = 5,000 cells. Unbounded, that is
 * ~100 MB per run and the whole table is re-encrypted on every debounced write.
 * 4,000 chars per output keeps a full page of text visible in the report; a
 * 512 K-char per-run budget (~1 MB UTF-16) means 50 runs cost at most ~50 MB
 * of output text, with small evals (≤128 cells) never clipped at all.
 */
export const MAX_PERSISTED_OUTPUT_CHARS = 4_000;
export const MAX_PERSISTED_RUN_OUTPUT_CHARS = 512_000;
/** Judge reasoning / scorer detail / HTTP body excerpts, per field. */
export const MAX_PERSISTED_DETAIL_CHARS = 2_000;

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max))}… [truncated for storage: ${text.length - max} more chars]`;
}

function compactCell(cell: EvalCellResult, outputBudget: number): EvalCellResult {
  const output = clip(cell.output, Math.min(MAX_PERSISTED_OUTPUT_CHARS, outputBudget));
  const scores = cell.scores.map((score) => ({
    ...score,
    ...(score.detail !== undefined
      ? { detail: clip(score.detail, MAX_PERSISTED_DETAIL_CHARS) }
      : {}),
    ...(score.perCriterion
      ? {
          perCriterion: score.perCriterion.map((c) => ({
            ...c,
            reasoning: clip(c.reasoning, MAX_PERSISTED_DETAIL_CHARS),
          })),
        }
      : {}),
  }));
  return {
    ...cell,
    output,
    ...(cell.error !== undefined ? { error: clip(cell.error, MAX_PERSISTED_DETAIL_CHARS) } : {}),
    scores,
    ...(cell.executed
      ? {
          executed: {
            ...cell.executed,
            bodyExcerpt: clip(cell.executed.bodyExcerpt, MAX_PERSISTED_DETAIL_CHARS),
          },
        }
      : {}),
  };
}

// Runs are immutable, so the compacted copy is cached per run object:
// partialize runs on every store write, but only the changed run is redone.
const compactCache = new WeakMap<EvalRun, EvalRun>();

/** The persisted form of a run: every cell kept, long text clipped to the budgets above. */
export function compactRunForStorage(run: EvalRun): EvalRun {
  const cached = compactCache.get(run);
  if (cached) return cached;
  let remaining = MAX_PERSISTED_RUN_OUTPUT_CHARS;
  const cells = run.cells.map((cell) => {
    const compacted = compactCell(cell, remaining);
    remaining = Math.max(0, remaining - Math.min(cell.output.length, MAX_PERSISTED_OUTPUT_CHARS));
    return compacted;
  });
  const compacted = { ...run, cells };
  compactCache.set(run, compacted);
  return compacted;
}

function prune(runs: Record<string, EvalRun>): Record<string, EvalRun> {
  const ids = Object.values(runs)
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(MAX_RUNS)
    .map((r) => r.id);
  if (ids.length === 0) return runs;
  const next = { ...runs };
  for (const id of ids) delete next[id];
  return next;
}

export const useEvalRunStore = create<EvalRunState>()(
  persist(
    (set, get) => ({
      ...DEFAULT_STATE,

      startRun: (init) => {
        const id = uuidv4();
        const run: EvalRun = {
          id,
          evalConfigId: init.evalConfigId,
          configName: init.configName,
          ...(init.datasetId ? { datasetId: init.datasetId } : {}),
          ...(init.datasetName ? { datasetName: init.datasetName } : {}),
          ...(init.modelLabels ? { modelLabels: init.modelLabels } : {}),
          ...(init.passThreshold !== undefined ? { passThreshold: init.passThreshold } : {}),
          ...(init.effort ? { effort: init.effort } : {}),
          ...(init.batched ? { batched: true } : {}),
          startedAt: Date.now(),
          status: 'running',
          cells: [],
          totalCells: init.totalCells,
        };
        set((s) => ({ runs: prune({ ...s.runs, [id]: run }) }));
        return id;
      },
      addCell: (runId, cell) => get().addCells(runId, [cell]),
      addCells: (runId, cells) =>
        set((s) => {
          const run = s.runs[runId];
          // A finished run is sealed: late cells from in-flight workers must not
          // land after the report was saved.
          if (run?.status !== 'running' || cells.length === 0) return {};
          return { runs: { ...s.runs, [runId]: { ...run, cells: [...run.cells, ...cells] } } };
        }),
      finishRun: (runId, status) =>
        set((s) => {
          const run = s.runs[runId];
          if (!run) return {};
          return {
            runs: { ...s.runs, [runId]: { ...run, status, finishedAt: Date.now() } },
          };
        }),
      deleteRun: (id) =>
        set((s) => {
          const next = { ...s.runs };
          delete next[id];
          return { runs: next };
        }),
      listRuns: () => newestFirst(get().runs),
    }),
    createPersistedStore<EvalRunState>({
      store: 'evalRuns',
      persistName: 'eval-runs-store',
      version: 1,
      steps: [],
      // A run appends a cell per completed (case × model). Debounce so a large
      // eval doesn't re-encrypt the whole table on every cell (O(n²) writes).
      wrapStorage: (storage) => debouncedStorage(storage, 400, 2000),
      partialize: (state) => ({
        runs: Object.fromEntries(
          Object.entries(state.runs).map(([id, run]) => [id, compactRunForStorage(run)])
        ),
      }),
      onRehydrate: (state) => {
        if (!state) return;
        // Validate per run: one corrupt run must not wipe the whole history.
        const { valid, invalid } = partitionRecords(
          state.runs,
          EvalRunStateSchema.shape.runs.valueType
        );
        const dropped = Object.keys(invalid).length > 0;
        if (dropped) {
          void quarantineInvalid('evalRuns', 'eval-runs-store', 'eval run', { runs: invalid });
          useEvalRunStore.setState({ runs: valid as Record<string, EvalRun> });
        }
        // A run still 'running' at hydrate time was interrupted by a reload.
        const runs = { ...(valid as Record<string, EvalRun>) };
        let touched = false;
        for (const [id, run] of Object.entries(runs)) {
          if (run.status === 'running') {
            runs[id] = { ...run, status: 'cancelled', interrupted: true, finishedAt: Date.now() };
            touched = true;
          }
        }
        if (touched) useEvalRunStore.setState({ runs });
      },
    })
  )
);
