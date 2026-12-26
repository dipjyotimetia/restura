import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvalProgress } from '../../lib/evalRunner';
import { useAiLabStore } from '../../store/useAiLabStore';
import { type EvalDraft, useAiLabUiStore } from '../../store/useAiLabUiStore';
import type { AiLabProviderConfig, EvalCellResult, EvalConfig, ScorerConfig } from '../../types';
import { EvalBuilder } from '../EvalBuilder';

const downloadBlob = vi.hoisted(() => vi.fn());
const live = vi.hoisted(() => ({
  running: false,
  progress: null as unknown,
  error: null,
  persistenceError: null,
  lastRunId: null as string | null,
  pendingReport: null as unknown,
  sweepRemaining: 0,
  start: vi.fn(),
  startSweep: vi.fn(),
  stop: vi.fn(),
  retrySave: vi.fn(async () => true),
}));
vi.mock('@/lib/shared/file-utils', async (original) => ({ ...(await original()), downloadBlob }));
vi.mock('../../hooks/useEvalRun', async (original) => ({
  ...(await original()),
  useEvalRun: () => live,
}));

const provider = (id: string, kind: string, extra = {}) =>
  ({
    id,
    provider: kind,
    label: id,
    pricingKnown: false,
    isLocal: false,
    models: ['m1', 'm2'],
    createdAt: 0,
    ...extra,
  }) as AiLabProviderConfig;

const judge = (kind: 'judge' | 'pairwise', providerConfigId = '', model = '') =>
  ({
    id: 'j',
    kind,
    judgeModel: { providerConfigId, model },
    passThreshold: 0.5,
    ...(kind === 'pairwise' ? { baseline: 'reference' } : { rubric: 'Is it right?' }),
  }) as ScorerConfig;

function show(draft: Partial<EvalDraft> = {}) {
  useAiLabUiStore.getState().newEvalDraft();
  useAiLabUiStore.getState().patchEvalDraft({
    configId: 'cfg',
    name: 'Capitals: v2',
    datasetId: 'd',
    selected: ['p1:m1'],
    ...draft,
  });
  return render(<EvalBuilder />);
}
const button = (name: RegExp | string) => screen.getByRole('button', { name });
const run = () => fireEvent.click(button(/^Run eval/));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(live, { running: false, progress: null, lastRunId: null, pendingReport: null });
  vi.spyOn(toast, 'error');
  vi.spyOn(toast, 'success');
  useAiLabStore.setState({
    providers: {
      p1: provider('p1', 'openai', { baseUrl: 'https://llm.example.com/v1' }),
      p2: provider('p2', 'openai-compatible'),
    },
    datasets: {
      d: { id: 'd', name: 'Data', cases: [{ id: 'c', vars: { country: 'France' } }], createdAt: 0 },
    },
    evalConfigs: {},
    prompts: {},
  } as never);
});
afterEach(() => vi.restoreAllMocks());

describe('EvalBuilder before a run', () => {
  it.each<[string, Partial<EvalDraft>, RegExp]>([
    ['no dataset', { datasetId: '' }, /^Pick a dataset/],
    ['no model', { selected: [] }, /^Select at least one model/],
    ['only a model that is gone', { selected: ['gone:m'] }, /^Select at least one model/],
    ['a judge without a model', { scorers: [judge('judge', 'p1')] }, /^Pick a judge model/],
    ['a pairwise judge without one', { scorers: [judge('pairwise')] }, /^Pick a judge model/],
    ['a judge under test', { scorers: [judge('judge', 'p1', 'm1')] }, /also being tested/],
  ])('keeps Run off with %s, also for the shortcut', (_name, draft, reason) => {
    show(draft);
    expect(button(/^Run eval/)).toBeDisabled();
    expect(screen.getByText(reason)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(live.start).not.toHaveBeenCalled();
  });

  it('runs with the shortcut and keeps one prompt record per eval', () => {
    show({ scorers: [judge('judge', 'p2', 'm2')] });
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    run();
    const [first, second] = live.start.mock.calls.map(([config]) => config as EvalConfig);
    expect(first).toMatchObject({
      id: 'cfg',
      datasetId: 'd',
      models: [{ providerConfigId: 'p1', model: 'm1' }],
    });
    expect(second?.promptId).toBe(first?.promptId);
    expect(Object.keys(useAiLabStore.getState().prompts)).toEqual([first?.promptId]);
    expect(useAiLabStore.getState().evalConfigs.cfg?.name).toBe('Capitals: v2');
    expect(screen.getByTestId('eval-cost-estimate')).toHaveTextContent('model calls');
  });

  it('does not start batch mode with a latency scorer', () => {
    show({ batch: true, scorers: [{ id: 'l', kind: 'latency', maxMs: 5 }] });
    run();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/cannot grade latency/));
    expect(live.start).not.toHaveBeenCalled();
  });

  it('sweeps the efforts the models take, and says when none takes one', () => {
    const view = show();
    fireEvent.click(button('Run at each effort level'));
    expect(live.startSweep).toHaveBeenCalledWith(expect.objectContaining({ id: 'cfg' }), [
      'low',
      'medium',
      'high',
    ]);
    view.unmount();
    show({ selected: ['p2:m1'] });
    fireEvent.click(button('Run at each effort level'));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/has an effort setting/));
    expect(live.startSweep).toHaveBeenCalledTimes(1);
  });
});

describe('EvalBuilder export for the CLI', () => {
  const exported = () => JSON.parse(downloadBlob.mock.calls[0]?.[0] as string);

  it('carries every setting of the draft and no credential', () => {
    show({
      batch: true,
      effort: 'low',
      tools: [{ name: 'lookup', description: 'd', inputSchema: { type: 'object' } }],
      scorers: [{ id: 's', kind: 'json-valid' }],
    });
    fireEvent.click(button(/Export for CLI/));
    expect(downloadBlob.mock.calls[0]?.[1]).toBe('Capitals_v2.eval.json');
    expect(exported()).toMatchObject({ batch: true, effort: 'low', tools: [{ name: 'lookup' }] });
    expect(JSON.stringify(exported())).toContain('https://llm.example.com/v1');
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('restura eval run'));
  });

  it('leaves out what the draft does not set', () => {
    show({ selected: ['p2:m1'] });
    fireEvent.click(button(/Export for CLI/));
    for (const key of ['batch', 'effort', 'tools']) expect(exported()).not.toHaveProperty(key);
  });

  it('asks for a dataset when the chosen one was deleted', () => {
    show({ datasetId: 'deleted' });
    fireEvent.click(button(/Export for CLI/));
    expect(toast.error).toHaveBeenCalledWith('Pick a dataset.');
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it.each([
    [new Error('disk full'), 'Export failed: disk full'],
    ['no reason', 'Export failed: no reason'],
  ])('reports a failed download (%s)', (cause, message) => {
    downloadBlob.mockImplementationOnce(() => {
      throw cause;
    });
    show();
    fireEvent.click(button(/Export for CLI/));
    expect(toast.error).toHaveBeenCalledWith(message);
  });
});

describe('EvalBuilder saved evals', () => {
  const saved = (id: string, updatedAt: number) =>
    ({
      id,
      name: `Saved ${id}`,
      promptId: `${id}-prompt`,
      datasetId: 'd',
      models: [{ providerConfigId: 'p1', model: 'm2' }],
      scorers: [],
      concurrency: 2,
      createdAt: 0,
      updatedAt,
    }) as EvalConfig;

  it('loads one, newest first, and deletes it only once confirmed', async () => {
    useAiLabStore.setState({
      evalConfigs: { a: saved('a', 1), b: saved('b', 2) },
      prompts: { 'a-prompt': { id: 'a-prompt', name: 'p', system: 'S', user: 'Say {{x}}' } },
    } as never);
    show();
    expect(screen.queryByRole('button', { name: 'Delete saved eval' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Saved evals'));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Saved b',
      'Saved a',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Saved a' }));
    expect(screen.getByLabelText(/^User prompt/)).toHaveValue('Say {{x}}');

    for (const choice of ['Cancel', 'Delete eval']) {
      fireEvent.click(button('Delete saved eval'));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('Delete "Saved a"?');
      fireEvent.click(within(dialog).getByRole('button', { name: choice }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect('a' in useAiLabStore.getState().evalConfigs).toBe(choice === 'Cancel');
    }
    expect(screen.getByLabelText('Eval name')).toHaveValue('My eval');
  });
});

describe('EvalBuilder live results', () => {
  const cell = (caseId: string, model: string, extra: Partial<EvalCellResult>) =>
    ({
      caseId,
      modelRef: { providerConfigId: 'p1', model },
      output: '',
      latencyMs: 12.4,
      scores: [],
      passed: false,
      ...extra,
    }) as EvalCellResult;

  it('shows each cell by label with its answer, its error or that it is empty', () => {
    live.progress = {
      completed: 3,
      total: 3,
      done: true,
      cells: [
        cell('c1', 'm1', { output: 'Paris', passed: true }),
        cell('c2', 'm1', { error: 'Rate limited' }),
        cell('c3', 'removed', {}),
      ],
    } satisfies Partial<EvalProgress>;
    live.lastRunId = 'r1';
    show();
    expect(screen.getByTestId('eval-run-status')).toHaveTextContent('3 of 3 results in, 1 passed');
    const results = screen.getByText('Live results').parentElement as HTMLElement;
    for (const text of ['Paris', 'Rate limited', 'Empty', 'removed']) {
      expect(within(results).getByText(text)).toBeInTheDocument();
    }
    fireEvent.click(button('View report'));
    expect(useAiLabUiStore.getState()).toMatchObject({ tab: 'reports', reportRunId: 'r1' });
  });

  it('caps a long list of results', () => {
    live.progress = {
      completed: 15,
      total: 15,
      done: true,
      cells: Array.from({ length: 15 }, (_, i) => cell(`c${i}`, 'm1', { output: `answer ${i}` })),
    } satisfies Partial<EvalProgress>;
    show();
    expect(screen.queryByText('answer 12')).toBeNull();
    fireEvent.click(button(/Show more \(3 left\)/));
    expect(screen.getByText('answer 14')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
  });

  it('offers Stop while running and Retry for an unsaved report', () => {
    live.running = true;
    const view = show();
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    fireEvent.click(button('Stop'));
    expect(live.stop).toHaveBeenCalledTimes(1);
    expect(live.start).not.toHaveBeenCalled();
    view.unmount();
    Object.assign(live, { running: false, pendingReport: {} });
    show({ selected: [] });
    fireEvent.click(button('Retry report save'));
    expect(live.retrySave).toHaveBeenCalledTimes(1);
  });

  it('saves the generation settings on the draft', () => {
    show({ selected: ['p2:m1'] });
    act(() => fireEvent.click(screen.getByRole('checkbox', { name: /Batch mode/ })));
    expect(useAiLabUiStore.getState().evalDraft.batch).toBe(true);
    expect(screen.getByText(/1 selected model has no batch mode/)).toBeInTheDocument();
  });
});
