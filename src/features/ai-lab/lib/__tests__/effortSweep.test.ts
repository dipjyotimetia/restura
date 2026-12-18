import { describe, expect, it } from 'vitest';
import type { EvalCellResult, EvalRun } from '../../types';
import { buildEffortSweep, cheapestGoodEffort, sweepEffortsFor } from '../effortSweep';

const cell = (model: string, passed: boolean, cost: number | null, out = 10): EvalCellResult => ({
  caseId: `c-${Math.random()}`,
  modelRef: { providerConfigId: 'p', model },
  output: '',
  ok: true,
  latencyMs: 1,
  cost,
  scores: [],
  passed,
  usage: { promptTokens: 1, completionTokens: out },
});

const run = (
  id: string,
  effort: EvalRun['effort'],
  cells: EvalCellResult[],
  extra: Partial<EvalRun> = {}
): EvalRun => ({
  id,
  evalConfigId: 'cfg',
  configName: 'eval',
  startedAt: Number(id.replace(/\D/g, '')) || 1,
  status: 'done',
  cells,
  totalCells: cells.length,
  ...(effort ? { effort } : {}),
  modelLabels: { 'p:a': 'Model A' },
  ...extra,
});

describe('buildEffortSweep', () => {
  it('takes the latest finished run per effort, in effort order, per model', () => {
    const sweep = buildEffortSweep(
      [
        run('r3', 'high', [cell('a', true, 0.03), cell('a', true, 0.03)]),
        run('r1', 'low', [cell('a', false, 0.01), cell('a', true, 0.01)]),
        run('r2', 'low', [cell('a', true, 0.01), cell('a', true, 0.01)]),
        run('r4', 'max', [cell('a', true, 1)], { status: 'cancelled' }),
        run('r5', undefined, [cell('a', true, 1)]),
        run('r6', 'medium', [cell('a', true, 1)], { evalConfigId: 'other' }),
      ],
      'cfg'
    );
    expect(sweep.efforts).toEqual(['low', 'high']);
    expect(sweep.axis).toBe('cost');
    expect(sweep.points).toEqual([
      expect.objectContaining({
        effort: 'low',
        label: 'Model A',
        passRate: 1,
        runId: 'r2',
        cells: 2,
      }),
      expect.objectContaining({ effort: 'high', passRate: 1, outputTokens: 20 }),
    ]);
    expect(sweep.points[0]?.costUSD).toBeCloseTo(0.02);
  });

  it('falls back to tokens when any cost is unknown and skips unevaluated cells', () => {
    const sweep = buildEffortSweep(
      [
        run('r1', 'low', [cell('a', true, null), { ...cell('a', false, 0), notEvaluated: true }]),
        run('r2', 'high', [cell('a', true, 0.5)]),
      ],
      'cfg'
    );
    expect(sweep.axis).toBe('tokens');
    expect(sweep.points[0]).toMatchObject({ costUSD: null, cells: 1, passRate: 1 });
  });

  it('keeps the cost axis when a call failed before reporting usage', () => {
    const { usage: _usage, ...failed } = cell('a', false, null);
    const sweep = buildEffortSweep(
      [run('r1', 'max', [cell('a', true, 0.2), { ...failed, ok: false, error: 'Provider 400' }])],
      'cfg'
    );
    expect(sweep.axis).toBe('cost');
    expect(sweep.points[0]).toMatchObject({ cells: 2, passRate: 0.5 });
    expect(sweep.points[0]?.costUSD).toBeCloseTo(0.2);
  });

  it('picks the lowest effort near each model’s best pass rate', () => {
    const sweep = buildEffortSweep(
      [
        run('r1', 'low', [cell('a', false, 0.01), cell('a', true, 0.01)]),
        run('r2', 'medium', [cell('a', true, 0.02), cell('a', true, 0.02)]),
        run('r3', 'high', [cell('a', true, 0.04), cell('a', true, 0.04)]),
      ],
      'cfg'
    );
    expect(cheapestGoodEffort(sweep).get('p:a')).toBe('medium');
  });
});

describe('sweepEffortsFor', () => {
  it('sweeps only the levels some model’s wire sends', () => {
    expect(sweepEffortsFor(['openai'])).toEqual(['low', 'medium', 'high']);
    expect(sweepEffortsFor(['openai', 'anthropic'])).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(sweepEffortsFor(['gemini', 'ollama', undefined])).toEqual([]);
  });
});

describe('buildEffortSweep edges', () => {
  it('keeps the newer run whichever order runs come in, and labels unknown models by key', () => {
    const sweep = buildEffortSweep(
      [
        run('r9', 'low', [cell('b', true, 0.01)], { modelLabels: undefined }),
        run('r2', 'low', [cell('b', false, 0.01)]),
        run('r5', 'high', [{ ...cell('b', false, null), notEvaluated: true }]),
      ],
      'cfg'
    );
    expect(sweep.points.map((p) => [p.effort, p.runId, p.label, p.passRate, p.cells])).toEqual([
      ['low', 'r9', 'p:b', 1, 1],
      ['high', 'r5', 'p:b', 0, 0],
    ]);
    expect(sweep.axis).toBe('tokens');
  });
});
