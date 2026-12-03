import { beforeEach, describe, expect, it } from 'vitest';
import type { EvalCellResult } from '../../types';
import { useEvalRunStore } from '../useEvalRunStore';

const CELL: EvalCellResult = {
  caseId: 'c1',
  modelRef: { providerConfigId: 'p1', model: 'm' },
  output: 'out',
  ok: true,
  latencyMs: 1,
  cost: 0,
  scores: [],
  passed: true,
};

describe('useEvalRunStore sealed runs', () => {
  beforeEach(() => useEvalRunStore.setState({ runs: {} }));

  it('refuses addCells after the run finished', () => {
    const s = useEvalRunStore.getState();
    const id = s.startRun({ evalConfigId: 'e', configName: 'n', totalCells: 2 });
    s.addCells(id, [CELL]);
    s.finishRun(id, 'cancelled');
    s.addCells(id, [CELL]);
    expect(useEvalRunStore.getState().runs[id]?.cells).toHaveLength(1);
  });
});
