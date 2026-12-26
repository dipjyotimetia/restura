import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiLabReportEnvelope } from '../../run-engine/reportEnvelope';
import type { Dataset, EvalRun } from '../../types';
import { ReportMatrix } from '../ReportMatrix';
import { ReportRunList } from '../ReportRunList';
import {
  judgeCriteria,
  labelForModel,
  type ModelStats,
  ReportSummary,
  statsByModel,
  statsBySplit,
} from '../ReportSummary';

const RUN: EvalRun = {
  id: 'run-1',
  evalConfigId: 'eval-1',
  configName: 'Regression suite',
  datasetId: 'dataset-1',
  datasetName: 'Checkout cases',
  modelLabels: { 'provider-a:model-a': 'Alpha' },
  startedAt: 1_700_000_000_000,
  status: 'done',
  totalCells: 4,
  cells: [
    {
      caseId: 'case-a',
      modelRef: { providerConfigId: 'provider-a', model: 'model-a' },
      output: 'accepted',
      ok: true,
      latencyMs: 24.2,
      cost: 0.12,
      passed: true,
      scores: [
        {
          scorerId: 'judge-1',
          kind: 'judge',
          passed: true,
          score: 1,
          detail: 'complete',
          perCriterion: [
            { name: 'Correctness', score: 1, pass: true, reasoning: 'yes' },
            { name: 'Style', score: 0, pass: false, reasoning: 'no' },
          ],
        },
      ],
      executed: { status: 201, latencyMs: 12.4, bodyExcerpt: 'created', ok: true },
    },
    {
      caseId: 'case-a',
      modelRef: { providerConfigId: 'provider-b', model: 'model-b' },
      output: '',
      ok: true,
      latencyMs: 36.8,
      cost: null,
      passed: false,
      scores: [{ scorerId: 'contains-1', kind: 'contains', passed: false }],
    },
    {
      caseId: 'case-b',
      modelRef: { providerConfigId: 'provider-a', model: 'model-a' },
      output: 'not scored',
      ok: true,
      latencyMs: 42,
      cost: 0,
      passed: false,
      notEvaluated: true,
      scores: [],
    },
  ],
};

const DATASET: Dataset = {
  id: 'dataset-1',
  name: 'Checkout cases',
  createdAt: 0,
  updatedAt: 0,
  cases: [{ id: 'case-a', vars: { region: 'au', role: 'buyer' } }],
};

const STATS: ModelStats[] = [
  {
    key: 'provider-a:model-a',
    label: 'Alpha',
    total: 2,
    passed: 2,
    passRate: 1,
    p50: 10.1,
    p95: 20.9,
    cost: null,
  },
  {
    key: 'provider-b:model-b',
    label: 'Beta',
    total: 2,
    passed: 1,
    passRate: 0.5,
    p50: 11.1,
    p95: 21.9,
    cost: 0,
  },
  {
    key: 'provider-c:model-c',
    label: 'Gamma',
    total: 2,
    passed: 1,
    passRate: 0.5,
    p50: 12.1,
    p95: 22.9,
    cost: 1.23456,
  },
  {
    key: 'provider-d:model-d',
    label: 'Delta',
    total: 0,
    passed: 0,
    passRate: 0,
    p50: 13.1,
    p95: 23.9,
    cost: 0.5,
  },
];

describe('report components', () => {
  it('calculates model and judge aggregates with recorded labels and incomplete score data', () => {
    expect(labelForModel(RUN, 'provider-a:model-a')).toBe('Alpha');
    expect(labelForModel(RUN, 'provider-b:model-b')).toBe('model-b');
    expect(labelForModel(RUN, 'legacy-key')).toBe('legacy-key');

    const runWithOnlyUnevaluatedModel: EvalRun = {
      ...RUN,
      cells: [
        ...RUN.cells,
        {
          caseId: 'case-c',
          modelRef: { providerConfigId: 'provider-c', model: 'model-c' },
          output: 'not evaluated',
          ok: true,
          latencyMs: 5,
          cost: 0,
          passed: false,
          notEvaluated: true,
          scores: [{ scorerId: 'judge-2', kind: 'judge', passed: false }],
        },
      ],
    };

    expect(statsByModel(runWithOnlyUnevaluatedModel)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'provider-a:model-a', total: 1, passed: 1, cost: 0.12 }),
        expect.objectContaining({ key: 'provider-b:model-b', total: 1, passed: 0, cost: null }),
        expect.objectContaining({ key: 'provider-c:model-c', total: 0, passed: 0, passRate: 0 }),
      ])
    );
    expect(judgeCriteria(runWithOnlyUnevaluatedModel)).toEqual([
      { name: 'Correctness', passed: 1, total: 1 },
      { name: 'Style', passed: 0, total: 1 },
    ]);
  });

  it('marks batched models instead of reporting a 0ms latency', () => {
    const batched: EvalRun = {
      ...RUN,
      batched: true,
      cells: RUN.cells.map((cell) =>
        cell.modelRef.model === 'model-a' ? { ...cell, latencyMs: 0 } : cell
      ),
    };
    const stats = statsByModel(batched);
    expect(stats.find((s) => s.key === 'provider-a:model-a')?.batched).toBe(true);
    expect(stats.find((s) => s.key === 'provider-b:model-b')?.batched).toBeUndefined();
    render(
      <ReportSummary
        run={batched}
        stats={stats}
        previousStatsByKey={new Map()}
        criteria={[]}
        hasPreviousRun={false}
      />
    );
    expect(screen.getAllByText('Batch mode')).toHaveLength(2);
    expect(screen.queryByText('0ms')).not.toBeInTheDocument();
    cleanup();
  });

  it('splits pass rates by train and held-out test cases only when the dataset holds some out', () => {
    expect(statsBySplit(RUN, DATASET)).toEqual([]);
    expect(statsBySplit(RUN, undefined)).toEqual([]);
    const heldOut: Dataset = {
      ...DATASET,
      cases: [
        { id: 'case-a', vars: {}, split: 'test' },
        { id: 'case-b', vars: {} },
      ],
    };
    const splits = statsBySplit(RUN, heldOut);
    // case-b's cell for model-a is notEvaluated, so train stays empty for it.
    expect(splits).toEqual([
      {
        key: 'provider-a:model-a',
        label: 'Alpha',
        train: { passed: 0, total: 0 },
        test: { passed: 1, total: 1 },
      },
      {
        key: 'provider-b:model-b',
        label: 'model-b',
        train: { passed: 0, total: 0 },
        test: { passed: 0, total: 1 },
      },
    ]);
    render(
      <ReportSummary
        run={RUN}
        stats={STATS}
        previousStatsByKey={new Map()}
        criteria={[]}
        splits={splits}
        hasPreviousRun={false}
      />
    );
    expect(screen.getByRole('columnheader', { name: 'Train' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: /^Test/ })).toBeVisible();
    // Model A: all of the run, nothing scored in train, one of one in test.
    const cells = within(screen.getByRole('row', { name: /^Alpha/ })).getAllByRole('cell');
    expect(cells.slice(1, 4).map((cell) => cell.textContent)).toEqual([
      '100% (2/2)',
      'Not scored',
      '100% (1/1)',
    ]);
  });

  it('renders actions, deltas, costs and judge criteria', () => {
    render(
      <ReportSummary
        run={RUN}
        stats={STATS}
        previousStatsByKey={
          new Map<string, ModelStats>([
            ['provider-a:model-a', { ...STATS[0]!, passRate: 0.5 }],
            ['provider-b:model-b', { ...STATS[1]!, passRate: 1 }],
            ['provider-c:model-c', { ...STATS[2]! }],
          ])
        }
        criteria={[
          { name: 'Correctness', passed: 1, total: 1 },
          { name: 'Style', passed: 0, total: 1 },
          { name: 'Completeness', passed: 1, total: 2 },
        ]}
        hasPreviousRun
        actions={<button type="button">Export</button>}
      >
        <p>Case matrix</p>
      </ReportSummary>
    );

    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.getByText('$1.2346')).toBeInTheDocument();
    expect(screen.getByText('Free')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Since last run' })).toBeInTheDocument();
    const change = (model: RegExp) =>
      within(screen.getByRole('row', { name: model })).getAllByRole('cell')[2]?.textContent;
    expect(change(/^Alpha/)).toBe('Up50%');
    expect(change(/^Beta/)).toBe('Down50%');
    expect(change(/^Gamma/)).toBe('No change');
    expect(change(/^Delta/)).toBe('');
    expect(screen.getByText('Style').nextSibling).toHaveClass('text-destructive');
    expect(screen.getByText('Completeness').nextSibling).toHaveTextContent('50% (1/2)');
    expect(screen.getByText('Case matrix')).toBeInTheDocument();
  });

  it('shows the case matrix fallback labels, result details, and selection controls', () => {
    const onDrillCaseChange = vi.fn();
    render(
      <ReportMatrix
        run={RUN}
        dataset={DATASET}
        stats={STATS.slice(0, 2)}
        drillCaseId="case-a"
        onDrillCaseChange={onDrillCaseChange}
      />
    );

    const first = screen.getByRole('button', { name: /^Case 1\s*region=au/ });
    const second = screen.getByRole('button', { name: /^Case 2\s*case-b/ });
    expect(first).toHaveAttribute('aria-expanded', 'true');
    expect(second).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('HTTP 201')).toBeInTheDocument();
    expect(screen.getByText('12ms')).toBeInTheDocument();
    expect(screen.getByText('accepted')).toBeInTheDocument();
    expect(screen.getByText('Empty')).toBeInTheDocument();
    expect(screen.getByText('complete')).toBeInTheDocument();
    fireEvent.click(first);
    fireEvent.click(second);
    expect(onDrillCaseChange).toHaveBeenNthCalledWith(1, null);
    expect(onDrillCaseChange).toHaveBeenNthCalledWith(2, 'case-b');
  });

  it('puts cases with a failure first and caps the rest', () => {
    const cells = Array.from({ length: 30 }, (_, i) => ({
      ...RUN.cells[0]!,
      caseId: `c${i}`,
      passed: i !== 29,
    }));
    render(
      <ReportMatrix
        run={{ ...RUN, cells }}
        stats={STATS.slice(0, 1)}
        drillCaseId={null}
        onDrillCaseChange={vi.fn()}
      />
    );
    const names = () => screen.getAllByRole('button', { name: /^Case/ }).map((b) => b.textContent);
    expect(names()).toHaveLength(25);
    expect(names()[0]).toContain('Case 30');
    expect(screen.getAllByText('Failed')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show more (5 left)' }));
    expect(names()).toHaveLength(30);
  });

  it('does not render an empty matrix and distinguishes selected eval and agent-suite reports', () => {
    const onSelect = vi.fn();
    const { container } = render(
      <ReportMatrix
        run={{ ...RUN, cells: [] }}
        stats={STATS}
        drillCaseId={null}
        onDrillCaseChange={vi.fn()}
      />
    );
    expect(container).toBeEmptyDOMElement();

    render(
      <ReportRunList
        selectedId="eval-report"
        onSelect={onSelect}
        reports={[
          {
            id: 'eval-report',
            kind: 'eval',
            name: 'Eval report',
            startedAt: RUN.startedAt,
            finishedAt: RUN.startedAt,
            status: 'passed',
            payload: RUN,
          },
          {
            id: 'agent-report',
            kind: 'agent-suite',
            name: 'Agent report',
            startedAt: RUN.startedAt,
            finishedAt: RUN.startedAt,
            status: 'failed',
            payload: { summary: { passed: 1, total: 2 } },
            suite: {},
          } as unknown as AiLabReportEnvelope,
          {
            id: 'eval-without-dataset',
            kind: 'eval',
            name: 'Legacy eval report',
            startedAt: RUN.startedAt,
            finishedAt: RUN.startedAt,
            status: 'passed',
            payload: { ...RUN, datasetName: undefined },
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /agent report/i }));
    // Only the run that failed says so.
    expect(screen.getByRole('button', { name: /agent report/i })).toHaveTextContent('Failed');
    expect(screen.getAllByText('Failed')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Eval report/ })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(onSelect).toHaveBeenCalledWith('agent-report');
  });

  it('omits optional report metadata and uses neutral styling for zero-rate criteria', () => {
    render(
      <ReportSummary
        run={{ ...RUN, datasetName: undefined }}
        stats={[]}
        previousStatsByKey={new Map()}
        criteria={[{ name: 'No samples', passed: 0, total: 0 }]}
        hasPreviousRun={false}
      />
    );

    expect(screen.queryByText('Checkout cases')).not.toBeInTheDocument();
    expect(screen.getByText('No samples')).toBeInTheDocument();
    expect(screen.getByText('No samples').nextSibling).not.toHaveClass('text-destructive');
    expect(screen.queryByText('Since last run')).not.toBeInTheDocument();
  });
});
