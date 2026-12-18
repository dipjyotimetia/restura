// Effort sweep: one eval run per reasoning effort, folded into quality-vs-cost
// points per model so the cheapest effort that still passes is easy to see.
import { type Provider, REASONING_EFFORTS, type ReasoningEffort } from '@shared/protocol/ai/types';
import type { EvalRun } from '../types';
import { modelKey } from './modelOptions';

export interface EffortSweepPoint {
  effort: ReasoningEffort;
  modelKey: string;
  label: string;
  /** Passed cells / evaluated cells, 0-1. */
  passRate: number;
  /** Cells counted toward the pass rate (not-evaluated cells are left out). */
  cells: number;
  /** Total USD for the model at this effort; null when any cell's cost is unknown. */
  costUSD: number | null;
  /** Output tokens for the model at this effort (always known when usage was reported). */
  outputTokens: number;
  runId: string;
}

export interface EffortSweep {
  points: EffortSweepPoint[];
  /** Efforts with a finished run, in effort order. */
  efforts: ReasoningEffort[];
  /** Cost is the x-axis only when every point's cost is known. */
  axis: 'cost' | 'tokens';
}

/**
 * The latest finished run per effort for one eval config. Runs without an
 * effort (provider default) are left out: their effort is unknown.
 */
export function buildEffortSweep(runs: EvalRun[], evalConfigId: string): EffortSweep {
  const latest = new Map<ReasoningEffort, EvalRun>();
  for (const run of runs) {
    if (run.evalConfigId !== evalConfigId || run.status !== 'done' || !run.effort) continue;
    const seen = latest.get(run.effort);
    if (!seen || run.startedAt > seen.startedAt) latest.set(run.effort, run);
  }
  const efforts = REASONING_EFFORTS.filter((e) => latest.has(e));
  const points: EffortSweepPoint[] = [];
  for (const effort of efforts) {
    const run = latest.get(effort) as EvalRun;
    const byModel = new Map<string, EffortSweepPoint>();
    for (const cell of run.cells) {
      const key = modelKey(cell.modelRef);
      let point = byModel.get(key);
      if (!point) {
        point = {
          effort,
          modelKey: key,
          label: run.modelLabels?.[key] ?? key,
          passRate: 0,
          cells: 0,
          costUSD: 0,
          outputTokens: 0,
          runId: run.id,
        };
        byModel.set(key, point);
      }
      if (!cell.notEvaluated) {
        point.cells += 1;
        if (cell.passed) point.passRate += 1;
      }
      // A call that failed before the provider reported usage cost nothing we can see:
      // it counts against the pass rate but must not blank the model's cost.
      const unbilled = cell.error !== undefined && cell.cost === null && !cell.usage;
      if (!unbilled) {
        point.costUSD =
          point.costUSD === null || cell.cost === null ? null : point.costUSD + cell.cost;
      }
      point.outputTokens += cell.usage?.completionTokens ?? 0;
    }
    for (const point of byModel.values()) {
      point.passRate = point.cells > 0 ? point.passRate / point.cells : 0;
      points.push(point);
    }
  }
  const axis = points.length > 0 && points.every((p) => p.costUSD !== null) ? 'cost' : 'tokens';
  return { points, efforts, axis };
}

/**
 * For each model, the lowest effort whose pass rate is within `tolerance` of
 * the model's best: the setting worth paying for.
 */
export function cheapestGoodEffort(
  sweep: EffortSweep,
  tolerance = 0.02
): Map<string, ReasoningEffort> {
  const out = new Map<string, ReasoningEffort>();
  const byModel = new Map<string, EffortSweepPoint[]>();
  for (const p of sweep.points) byModel.set(p.modelKey, [...(byModel.get(p.modelKey) ?? []), p]);
  for (const [key, pts] of byModel) {
    const best = Math.max(...pts.map((p) => p.passRate));
    const pick = pts.find((p) => p.passRate >= best - tolerance);
    if (pick) out.set(key, pick.effort);
  }
  return out;
}

/** The effort levels each provider's wire actually sends (provider-routes). */
const WIRE_EFFORTS: Partial<Record<Provider, readonly ReasoningEffort[]>> = {
  anthropic: REASONING_EFFORTS,
  // Chat Completions takes low/medium/high; higher levels are sent as high.
  openai: ['low', 'medium', 'high'],
  'azure-openai': ['low', 'medium', 'high'],
  openrouter: ['low', 'medium', 'high'],
};

/**
 * Levels worth sweeping for these models: only ones some model's wire sends
 * as a distinct setting. Empty when no provider takes an effort at all.
 */
export function sweepEffortsFor(providers: ReadonlyArray<Provider | undefined>): ReasoningEffort[] {
  const wanted = new Set(providers.flatMap((p) => (p ? (WIRE_EFFORTS[p] ?? []) : [])));
  return REASONING_EFFORTS.filter((e) => wanted.has(e));
}
