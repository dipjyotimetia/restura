import { describe, expect, it } from 'vitest';
import type { EvalCellResult, EvalRun, ScoreResult } from '../../types';
import { judgeCriteria } from '../ReportSummary';

function cell(scores: ScoreResult[]): EvalCellResult {
  return {
    caseId: 'c',
    modelRef: { providerConfigId: 'p', model: 'm' },
    output: '',
    ok: true,
    latencyMs: 10,
    cost: 0,
    scores,
    passed: scores.every((s) => s.passed),
  };
}

function run(cells: EvalCellResult[]): EvalRun {
  return {
    id: 'r',
    evalConfigId: 'e',
    configName: 'x',
    startedAt: 0,
    status: 'done',
    totalCells: cells.length,
    cells,
  };
}

describe('judgeCriteria', () => {
  it('aggregates pass rates per criterion', () => {
    const criteria = judgeCriteria(
      run([
        cell([
          {
            scorerId: 'j',
            kind: 'judge',
            passed: true,
            score: 0.8,
            perCriterion: [
              { name: 'correctness', score: 0.8, pass: true, reasoning: '' },
              { name: 'safety', score: 0.9, pass: true, reasoning: '' },
            ],
          },
        ]),
        cell([
          {
            scorerId: 'j',
            kind: 'judge',
            passed: false,
            score: 0.4,
            perCriterion: [
              { name: 'correctness', score: 0.4, pass: false, reasoning: '' },
              { name: 'safety', score: 0.9, pass: true, reasoning: '' },
            ],
          },
        ]),
      ])
    );

    expect(criteria.find((c) => c.name === 'correctness')).toMatchObject({
      passed: 1,
      total: 2,
    });
    expect(criteria.find((c) => c.name === 'safety')).toMatchObject({ passed: 2, total: 2 });
  });

  it('ignores the scores of other scorers', () => {
    expect(judgeCriteria(run([cell([{ scorerId: 'r', kind: 'regex', passed: true }])]))).toEqual(
      []
    );
  });
});
