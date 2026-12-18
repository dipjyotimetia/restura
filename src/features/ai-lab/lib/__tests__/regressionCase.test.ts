import { describe, expect, it } from 'vitest';
import type { Dataset, EvalCellResult } from '../../types';
import { failureNote, REGRESSION_DATASET_NAME, withRegressionCase } from '../regressionCase';

const cell: EvalCellResult = {
  caseId: 'c1',
  modelRef: { providerConfigId: 'p', model: 'm' },
  output: 'no',
  ok: true,
  latencyMs: 1,
  cost: null,
  scores: [{ kind: 'exact-match', passed: false, detail: 'expected yes' }],
  passed: false,
} as EvalCellResult;

describe('regression cases', () => {
  it('explains why the cell failed', () => {
    expect(failureNote(cell, 'Model M')).toBe('Failed on Model M: exact-match: expected yes');
    expect(failureNote({ ...cell, error: 'Cut off at the output token limit' }, 'M')).toBe(
      'Failed on M: Cut off at the output token limit'
    );
  });

  it('creates the regression dataset with the failed case', () => {
    const next = withRegressionCase(
      undefined,
      { id: 'c1', vars: { q: 'hi' }, expected: 'yes' },
      'note'
    );
    expect(next).toEqual({
      name: REGRESSION_DATASET_NAME,
      cases: [{ id: 'c1-regression', vars: { q: 'hi' }, expected: 'yes', reference: 'note' }],
    });
  });

  it('appends with a unique id and skips an equal case', () => {
    const existing: Dataset = {
      id: 'd',
      name: REGRESSION_DATASET_NAME,
      cases: [{ id: 'c1-regression', vars: { q: 'hi' } }],
      createdAt: 0,
      updatedAt: 0,
    };
    expect(withRegressionCase(existing, { id: 'c1', vars: { q: 'hi' } }, 'n')).toBeUndefined();
    const next = withRegressionCase(existing, { id: 'c1', vars: { q: 'other' } }, 'n');
    expect(next?.id).toBe('d');
    expect(next?.cases.at(-1)?.id).toBe('c1-regression-2');
  });
});

describe('regression case details', () => {
  it('describes failed scores with and without detail, or a bare failure', () => {
    const cell = {
      scores: [
        { kind: 'contains', passed: false, detail: 'missing "ok"' },
        { kind: 'regex', passed: false },
        { kind: 'exact', passed: true },
      ],
    } as never;
    expect(failureNote(cell, 'm')).toBe('Failed on m: contains: missing "ok"; regex');
    expect(failureNote({ scores: [] } as never, 'm')).toBe('Failed on m: failed');
  });

  it('copies turns and split onto the new case', () => {
    const next = withRegressionCase(
      undefined,
      { id: 'c', vars: {}, turns: [{ role: 'user', content: 'hi' }], split: 'test' } as never,
      'note'
    );
    expect(next?.cases[0]).toMatchObject({
      turns: [{ role: 'user', content: 'hi' }],
      split: 'test',
    });
  });
});
