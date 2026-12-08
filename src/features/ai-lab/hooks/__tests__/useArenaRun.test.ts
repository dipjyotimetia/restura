import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunArena = vi.hoisted(() => vi.fn());
vi.mock('@/features/ai-lab/lib/arenaRunner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/arenaRunner')>();
  return { ...actual, runArena: mockRunArena };
});

import { setAiLabReportRepositoryForTests } from '../../run-engine/reportRepository';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useArenaStore } from '../../store/useArenaStore';
import { dismissArenaPendingReport, useArenaRun } from '../useArenaRun';

const MODELS = [
  { providerConfigId: 'p', model: 'a' },
  { providerConfigId: 'p', model: 'b' },
];

function config() {
  return {
    datasetId: 'ds',
    datasetName: 'Dataset',
    models: MODELS,
    modelLabels: { 'p:a': 'A', 'p:b': 'B' },
    judgeModel: { providerConfigId: 'p', model: 'judge' },
    concurrency: 1,
  };
}

describe('useArenaRun on the RunEngine (#1046)', () => {
  beforeEach(() => {
    dismissArenaPendingReport();
    mockRunArena.mockReset();
    useArenaStore.setState({ runs: {} });
    useAiLabStore.setState({
      runReports: {},
      providers: {},
      datasets: {
        ds: {
          id: 'ds',
          name: 'Dataset',
          cases: [{ id: 'c1', vars: {} }],
          createdAt: 0,
          updatedAt: 0,
        },
      },
      favoriteModelKeys: [],
      recentModelKeys: [],
    });
    setAiLabReportRepositoryForTests({ load: async () => ({}), save: async () => {} });
  });

  it('persists a finished run to the arena history and the Reports tab', async () => {
    mockRunArena.mockResolvedValue({
      matches: [{ a: 'p:a', b: 'p:b', winner: 'a' }],
      modelKeys: ['p:a', 'p:b'],
    });
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    await waitFor(() => expect(result.current.running).toBe(false));
    const runId = result.current.lastRunId!;
    await waitFor(() => expect(useAiLabStore.getState().runReports[runId]).toBeDefined());
    expect(useArenaStore.getState().runs[runId]?.status).toBe('done');
    const report = useAiLabStore.getState().runReports[runId]!;
    expect(report.kind).toBe('arena');
    expect(report.status).toBe('passed');
  });

  it('reports a partial run as failed with a reason', async () => {
    mockRunArena.mockResolvedValue({
      matches: [
        { a: 'p:a', b: 'p:b', winner: 'a' },
        { a: 'p:a', b: 'p:b', winner: 'error', error: 'boom' },
      ],
      modelKeys: ['p:a', 'p:b'],
    });
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    await waitFor(() => expect(result.current.running).toBe(false));
    const runId = result.current.lastRunId!;
    await waitFor(() => expect(useAiLabStore.getState().runReports[runId]).toBeDefined());
    const report = useAiLabStore.getState().runReports[runId]!;
    expect(report.status).toBe('failed');
    expect(report.statusReason).toBe('1 of 2 matches failed');
    expect(useArenaStore.getState().runs[runId]?.status).toBe('partial');
  });

  it('Stop cancels through the engine signal and keeps the matches judged so far', async () => {
    mockRunArena.mockImplementation(
      (_input: unknown, _onProgress: unknown, signal: AbortSignal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () =>
            resolve({ matches: [{ a: 'p:a', b: 'p:b', winner: 'b' }], modelKeys: ['p:a', 'p:b'] })
          );
        })
    );
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    expect(result.current.running).toBe(true);
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.running).toBe(false));
    const run = useArenaStore.getState().runs[result.current.lastRunId!]!;
    expect(run.status).toBe('cancelled');
    expect(run.matches).toHaveLength(1);
  });

  it('a failed report save blocks the next run until it is retried', async () => {
    let fail = true;
    const save = vi.fn(async () => {
      if (fail) throw new Error('quota');
    });
    setAiLabReportRepositoryForTests({ load: async () => ({}), save });
    mockRunArena.mockResolvedValue({ matches: [], modelKeys: ['p:a', 'p:b'] });
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    await waitFor(() => expect(result.current.persistenceError).toMatch(/quota/));
    expect(result.current.pendingReport).not.toBeNull();
    expect(result.current.running).toBe(false);

    act(() => result.current.start(config()));
    expect(mockRunArena).toHaveBeenCalledTimes(1);
    expect(result.current.persistenceError).toMatch(/Retry the pending report save/);

    fail = false;
    await act(async () => {
      expect(await result.current.retrySave()).toBe(true);
    });
    expect(result.current.pendingReport).toBeNull();
    expect(result.current.persistenceError).toBeNull();
    act(() => result.current.start(config()));
    await waitFor(() => expect(mockRunArena).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.running).toBe(false));
  });

  it('refuses a new run while the report is still saving, and stays running until it lands', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    setAiLabReportRepositoryForTests({ load: async () => ({}), save: () => gate });
    mockRunArena.mockResolvedValue({ matches: [], modelKeys: ['p:a', 'p:b'] });
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    await waitFor(() => expect(result.current.pendingReport).not.toBeNull());
    expect(result.current.running).toBe(true);
    act(() => result.current.start(config()));
    expect(mockRunArena).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await gate;
    });
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.pendingReport).toBeNull();
  });

  it('dismissing a pending report unblocks new runs', async () => {
    setAiLabReportRepositoryForTests({
      load: async () => ({}),
      save: async () => {
        throw new Error('quota');
      },
    });
    mockRunArena.mockResolvedValue({ matches: [], modelKeys: ['p:a', 'p:b'] });
    const { result } = renderHook(() => useArenaRun());
    act(() => result.current.start(config()));
    await waitFor(() => expect(result.current.pendingReport).not.toBeNull());
    await waitFor(() => expect(result.current.running).toBe(false));
    act(() => result.current.dismissPendingReport());
    act(() => result.current.start(config()));
    await waitFor(() => expect(mockRunArena).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.running).toBe(false));
    act(() => result.current.dismissPendingReport());
  });
});
