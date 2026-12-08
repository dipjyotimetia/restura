import { beforeEach, describe, expect, it } from 'vitest';
import type { EvalCellResult, EvalRun } from '../../types';
import {
  compactRunForStorage,
  MAX_PERSISTED_DETAIL_CHARS,
  MAX_PERSISTED_OUTPUT_CHARS,
  MAX_PERSISTED_RUN_OUTPUT_CHARS,
  useEvalRunStore,
} from '../useEvalRunStore';

function reset() {
  useEvalRunStore.setState({ runs: {} });
}

function cell(passed: boolean): EvalCellResult {
  return {
    caseId: 'c',
    modelRef: { providerConfigId: 'p', model: 'm' },
    output: 'out',
    ok: true,
    latencyMs: 10,
    cost: 0,
    scores: [],
    passed,
  };
}

describe('useEvalRunStore lifecycle', () => {
  beforeEach(reset);

  it('starts a run in the running state with the right totals', () => {
    const id = useEvalRunStore
      .getState()
      .startRun({ evalConfigId: 'e', configName: 'My eval', totalCells: 4 });
    const run = useEvalRunStore.getState().runs[id];
    expect(run?.status).toBe('running');
    expect(run?.totalCells).toBe(4);
    expect(run?.cells).toHaveLength(0);
  });

  it('appends cells and finishes the run', () => {
    const id = useEvalRunStore
      .getState()
      .startRun({ evalConfigId: 'e', configName: 'n', totalCells: 2 });
    useEvalRunStore.getState().addCell(id, cell(true));
    useEvalRunStore.getState().addCell(id, cell(false));
    useEvalRunStore.getState().finishRun(id, 'done');
    const run = useEvalRunStore.getState().runs[id];
    expect(run?.cells).toHaveLength(2);
    expect(run?.status).toBe('done');
    expect(run?.finishedAt).toBeTypeOf('number');
  });

  it('addCell / finishRun on an unknown run id are no-ops', () => {
    useEvalRunStore.getState().addCell('nope', cell(true));
    useEvalRunStore.getState().finishRun('nope', 'done');
    expect(Object.keys(useEvalRunStore.getState().runs)).toHaveLength(0);
  });

  it('deletes a run', () => {
    const id = useEvalRunStore
      .getState()
      .startRun({ evalConfigId: 'e', configName: 'n', totalCells: 1 });
    useEvalRunStore.getState().deleteRun(id);
    expect(useEvalRunStore.getState().runs[id]).toBeUndefined();
  });

  it('lists runs newest-first', () => {
    const runs: Record<string, EvalRun> = {};
    for (let i = 0; i < 3; i++) {
      runs[`r${i}`] = {
        id: `r${i}`,
        evalConfigId: 'e',
        configName: `n${i}`,
        startedAt: i * 1000,
        status: 'done',
        cells: [],
        totalCells: 0,
      };
    }
    useEvalRunStore.setState({ runs });
    expect(
      useEvalRunStore
        .getState()
        .listRuns()
        .map((r) => r.id)
    ).toEqual(['r2', 'r1', 'r0']);
  });

  it('prunes to the 50 most recent runs when a new run starts', () => {
    const runs: Record<string, EvalRun> = {};
    for (let i = 1; i <= 50; i++) {
      runs[`r${i}`] = {
        id: `r${i}`,
        evalConfigId: 'e',
        configName: 'n',
        startedAt: i, // r1 is the oldest
        status: 'done',
        cells: [],
        totalCells: 0,
      };
    }
    useEvalRunStore.setState({ runs });
    // The new run has the latest Date.now() startedAt → the oldest (r1) is evicted.
    useEvalRunStore.getState().startRun({ evalConfigId: 'e', configName: 'fresh', totalCells: 0 });
    const all = useEvalRunStore.getState().runs;
    expect(Object.keys(all)).toHaveLength(50);
    expect(all.r1).toBeUndefined();
  });
});

describe('useEvalRunStore persisted size budget', () => {
  beforeEach(reset);

  function runWith(cells: EvalCellResult[]): EvalRun {
    return {
      id: 'r',
      evalConfigId: 'e',
      configName: 'n',
      startedAt: 1,
      status: 'done',
      cells,
      totalCells: cells.length,
    };
  }

  it('keeps every cell but clips long outputs and judge text in the persisted copy only', () => {
    const big = 'x'.repeat(MAX_PERSISTED_OUTPUT_CHARS + 500);
    const long = cell(true);
    long.output = big;
    long.scores = [
      {
        scorerId: 's',
        kind: 'judge',
        score: 1,
        passed: true,
        detail: 'd'.repeat(MAX_PERSISTED_DETAIL_CHARS + 1),
        perCriterion: [{ name: 'c', score: 1, pass: true, reasoning: 'r'.repeat(5_000) }],
      },
    ];
    const run = runWith([long, cell(false)]);
    const stored = compactRunForStorage(run);

    expect(stored.cells).toHaveLength(2);
    expect(stored.cells[0]!.output.startsWith('x'.repeat(MAX_PERSISTED_OUTPUT_CHARS))).toBe(true);
    expect(stored.cells[0]!.output).toMatch(/truncated for storage: 500 more chars/);
    expect(stored.cells[0]!.scores[0]!.detail!.length).toBeLessThan(
      MAX_PERSISTED_DETAIL_CHARS + 80
    );
    expect(stored.cells[0]!.scores[0]!.perCriterion![0]!.reasoning.length).toBeLessThan(2_100);
    expect(stored.cells[0]!.passed).toBe(true);
    expect(stored.cells[1]).toEqual(cell(false));
    // In-memory run is untouched, and the compacted copy is cached per run object.
    expect(run.cells[0]!.output).toBe(big);
    expect(compactRunForStorage(run)).toBe(stored);
  });

  it('caps the total persisted output text per run', () => {
    const count = Math.ceil(MAX_PERSISTED_RUN_OUTPUT_CHARS / MAX_PERSISTED_OUTPUT_CHARS) + 10;
    const cells = Array.from({ length: count }, () => ({
      ...cell(true),
      output: 'y'.repeat(MAX_PERSISTED_OUTPUT_CHARS),
    }));
    const stored = compactRunForStorage(runWith(cells));
    expect(stored.cells).toHaveLength(count);
    const kept = stored.cells.reduce((n, c) => n + c.output.replace(/….*$/, '').length, 0);
    expect(kept).toBe(MAX_PERSISTED_RUN_OUTPUT_CHARS);
    expect(stored.cells.at(-1)!.output).toMatch(/^… \[truncated for storage/);
  });
});
