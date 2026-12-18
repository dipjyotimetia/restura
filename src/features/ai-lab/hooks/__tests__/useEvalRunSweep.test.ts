import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvalCellResult, EvalConfig } from '../../types';

const mockRunEval = vi.hoisted(() => vi.fn());
vi.mock('@/features/ai-lab/lib/evalRunner', () => ({ runEval: mockRunEval }));

import { setAiLabReportRepositoryForTests } from '../../run-engine/reportRepository';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useEvalRunStore } from '../../store/useEvalRunStore';
import { useEvalRun } from '../useEvalRun';

const CELL: EvalCellResult = {
  caseId: 'c1',
  modelRef: { providerConfigId: 'p1', model: 'm' },
  output: 'out',
  ok: true,
  latencyMs: 10,
  cost: 0.01,
  scores: [],
  passed: true,
};

function seedConfig(): EvalConfig {
  useAiLabStore.setState({
    providers: {},
    prompts: { pr: { id: 'pr', name: 'p', system: '', user: 'u', createdAt: 0, updatedAt: 0 } },
    datasets: {
      ds: { id: 'ds', name: 'd', cases: [{ id: 'c1', vars: {} }], createdAt: 0, updatedAt: 0 },
    },
    evalConfigs: {},
    favoriteModelKeys: [],
    recentModelKeys: [],
    runReports: {},
  });
  return {
    id: 'cfg',
    name: 'eval',
    promptId: 'pr',
    datasetId: 'ds',
    models: [{ providerConfigId: 'p1', model: 'm' }],
    scorers: [],
    concurrency: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

const efforts = () =>
  Object.values(useEvalRunStore.getState().runs)
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((run) => run.effort);

describe('effort sweep', () => {
  beforeEach(() => {
    mockRunEval.mockReset();
    useEvalRunStore.setState({ runs: {} });
    setAiLabReportRepositoryForTests({ load: async () => ({}), save: async () => {} });
  });

  it('runs the eval once per effort, in order, recording each effort', async () => {
    mockRunEval.mockImplementation(async (_input, onProgress: (p: unknown) => void) => {
      onProgress({ completed: 1, total: 1, cells: [CELL], done: true });
      return [CELL];
    });
    const { result } = renderHook(() => useEvalRun());
    act(() => result.current.startSweep(seedConfig(), ['low', 'high', 'max']));
    await waitFor(() => expect(mockRunEval).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(mockRunEval.mock.calls.map((call) => call[0].effort)).toEqual(['low', 'high', 'max']);
    expect(efforts()).toEqual(['low', 'high', 'max']);
    expect(result.current.sweepRemaining).toBe(0);
  });

  it('stops the whole sweep when a run fails', async () => {
    mockRunEval.mockRejectedValue(new Error('provider down'));
    const { result } = renderHook(() => useEvalRun());
    act(() => result.current.startSweep(seedConfig(), ['low', 'high']));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(mockRunEval).toHaveBeenCalledTimes(1);
    expect(result.current.sweepRemaining).toBe(0);
  });

  it('Stop drops the queued efforts', async () => {
    let release: () => void = () => {};
    mockRunEval.mockImplementation(
      (_input, _onProgress, signal: AbortSignal) =>
        new Promise((resolve, reject) => {
          release = () => resolve([CELL]);
          signal.addEventListener('abort', () => reject(new Error('cancelled')));
        })
    );
    const { result } = renderHook(() => useEvalRun());
    act(() => result.current.startSweep(seedConfig(), ['low', 'medium', 'high']));
    await waitFor(() => expect(result.current.sweepRemaining).toBe(2));
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.running).toBe(false));
    release();
    expect(mockRunEval).toHaveBeenCalledTimes(1);
    expect(result.current.sweepRemaining).toBe(0);
  });

  it('does not queue anything when the eval cannot start', () => {
    const { result } = renderHook(() => useEvalRun());
    const config = { ...seedConfig(), promptId: 'missing' };
    act(() => result.current.startSweep(config, ['low', 'high']));
    expect(mockRunEval).not.toHaveBeenCalled();
    expect(result.current.sweepRemaining).toBe(0);
  });

  it('ignores an empty sweep and a sweep while a run is going', async () => {
    let release: () => void = () => {};
    mockRunEval.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve([CELL]);
        })
    );
    const { result } = renderHook(() => useEvalRun());
    act(() => result.current.startSweep(seedConfig(), []));
    expect(mockRunEval).not.toHaveBeenCalled();
    act(() => result.current.startSweep({ ...seedConfig(), batch: true }, ['low']));
    await waitFor(() => expect(mockRunEval).toHaveBeenCalledTimes(1));
    expect(mockRunEval.mock.calls[0]?.[0]).toMatchObject({ batch: true, effort: 'low' });
    expect(Object.values(useEvalRunStore.getState().runs)[0]).toMatchObject({ batched: true });
    act(() => result.current.startSweep(seedConfig(), ['high']));
    act(() => release());
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(mockRunEval).toHaveBeenCalledTimes(1);
  });

  it('drops the rest of the sweep when the next run cannot start', async () => {
    mockRunEval.mockImplementation(async () => {
      // The prompt is deleted while the first run is going.
      useAiLabStore.setState({ prompts: {} });
      return [CELL];
    });
    const { result } = renderHook(() => useEvalRun());
    act(() => result.current.startSweep(seedConfig(), ['low', 'medium', 'high']));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(mockRunEval).toHaveBeenCalledTimes(1);
    expect(result.current.sweepRemaining).toBe(0);
  });
});
