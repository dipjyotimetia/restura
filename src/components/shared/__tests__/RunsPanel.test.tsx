import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionRunResult } from '@/features/collections/lib/collectionRunner';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { RunsPanel } from '../RunsPanel';

// Stub the lazily-loaded runner so we can observe the rerun hand-off.
vi.mock('@/features/collections/components/sidebarLazyDialogs', () => ({
  CollectionRunnerDialog: ({
    scope,
    initialConfig,
    onClose,
  }: {
    scope: { collectionId: string } | null;
    initialConfig?: unknown;
    onClose: () => void;
  }) =>
    scope ? (
      <div data-testid="runner">
        <span>runner for {scope.collectionId}</span>
        <pre data-testid="runner-config">{JSON.stringify(initialConfig)}</pre>
        <button type="button" onClick={onClose}>
          close runner
        </button>
      </div>
    ) : null,
}));

function collectionRun(over: Partial<CollectionRunResult> = {}): CollectionRunResult {
  return {
    id: 'cr1',
    collectionId: 'c1',
    collectionName: 'API',
    scopeName: 'Smoke',
    startedAt: Date.now(),
    durationMs: 120,
    iterations: 1,
    dataRows: 0,
    outcome: 'completed',
    requests: [
      {
        itemId: 'ok',
        itemName: 'Ok request',
        protocol: 'http',
        iteration: 0,
        status: 'success',
        httpStatus: 200,
        assertions: [],
      },
      {
        itemId: 'bad',
        itemName: 'Bad request',
        protocol: 'http',
        iteration: 0,
        status: 'failed',
        httpStatus: 500,
        assertions: [],
      },
    ],
    summary: { total: 3, passed: 1, failed: 1, skipped: 1 },
    ...over,
  };
}

describe('RunsPanel', () => {
  beforeEach(() => {
    useCollectionRunStore.setState({ runs: [] });
    useCollectionStore.setState({ collections: [] });
  });

  it('offers to run a collection, and nothing to clear before the first run', () => {
    useCollectionStore.setState({ collections: [{ id: 'c1', name: 'API', items: [] }] });
    render(<RunsPanel />);
    expect(screen.getByRole('button', { name: 'Run a collection' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Clear/ })).toBeNull();
  });

  it('says there are no runs while there is no collection and no run', () => {
    render(<RunsPanel />);
    expect(screen.getByText('No runs yet')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Collection runs' })).toBeNull();
  });

  it('runs the collection chosen from the menu, without an earlier configuration', async () => {
    const user = userEvent.setup();
    useCollectionStore.setState({
      collections: [
        { id: 'c1', name: 'API', items: [] },
        { id: 'c2', name: 'Billing', items: [] },
      ],
    });
    render(<RunsPanel />);
    await user.click(screen.getByRole('button', { name: 'Run a collection' }));
    await user.click(screen.getByRole('menuitem', { name: 'Billing' }));
    expect(screen.getByText('runner for c2')).toBeInTheDocument();
    expect(screen.getByTestId('runner-config')).toBeEmptyDOMElement();
  });

  it('shows the newest five runs, then the rest on request', () => {
    useCollectionRunStore.setState({
      runs: Array.from({ length: 7 }, (_, i) =>
        collectionRun({ id: `run-${i}`, scopeName: `Run ${i}` })
      ),
    });
    render(<RunsPanel />);
    expect(screen.getAllByTitle(/^Run \d$/)).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: /Show more|Show 2 more/ }));
    expect(screen.getAllByTitle(/^Run \d$/)).toHaveLength(7);
  });

  it('summarises collection runs and opens the run detail', () => {
    useCollectionRunStore.setState({
      runs: [
        collectionRun(),
        collectionRun({
          id: 'cr2',
          scopeName: 'Green',
          summary: { total: 1, passed: 1, failed: 0, skipped: 0 },
          requests: [],
        }),
      ],
    });
    render(<RunsPanel />);
    expect(screen.getByText('1 failed')).toBeTruthy();
    expect(screen.getByText('1 skipped')).toBeTruthy();
    expect(screen.getAllByText(/failed/)).toHaveLength(1);
    fireEvent.click(screen.getByTitle('Smoke'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Bad request')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('marks a run that was stopped before it finished', () => {
    const summary = { total: 1, passed: 1, failed: 0, skipped: 0 };
    useCollectionRunStore.setState({
      runs: [
        collectionRun({ id: 'a', scopeName: 'Halted', outcome: 'aborted', summary }),
        collectionRun({ id: 'b', scopeName: 'Whole', summary }),
      ],
    });
    render(<RunsPanel />);
    expect(screen.getAllByText('Stopped')).toHaveLength(1);
    expect(screen.getByTitle('Halted').closest('button')).toHaveTextContent('Stopped');
    expect(screen.getByTitle('Whole').closest('button')).not.toHaveTextContent('Stopped');
  });

  it('compares the opened run with another run of the same collection only', () => {
    useCollectionRunStore.setState({
      runs: [
        collectionRun(),
        collectionRun({ id: 'cr2', scopeName: 'Previous' }),
        collectionRun({ id: 'cr3', scopeName: 'Other collection', collectionId: 'c2' }),
      ],
    });
    render(<RunsPanel />);
    fireEvent.click(screen.getByTitle('Smoke'));
    const select = screen.getByRole('combobox', { name: 'Compare with' }) as HTMLSelectElement;
    // Neither the open run itself nor a run of another collection is offered.
    expect([...select.options].map((o) => o.value)).toEqual(['', 'cr2']);
    fireEvent.change(select, { target: { value: 'cr2' } });
    expect(screen.getByRole('region', { name: 'What changed between the runs' })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    // The only run of its collection has nothing to be compared with.
    fireEvent.click(screen.getByTitle('Other collection'));
    expect(screen.queryByRole('combobox', { name: 'Compare with' })).toBeNull();
  });

  it('hands a rerun of failed requests to the runner with the saved configuration', () => {
    useCollectionRunStore.setState({
      runs: [
        collectionRun({
          configuration: {
            runnableIds: ['ok', 'bad'],
            environmentId: 'env-1',
            iterations: 2,
            delayMs: 50,
            stopOnFailure: true,
            usedDataFile: false,
            retention: 'metadata',
          },
        }),
      ],
    });
    render(<RunsPanel />);
    fireEvent.click(screen.getByTitle('Smoke'));
    fireEvent.click(screen.getByRole('button', { name: /Rerun failed/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('runner for c1')).toBeTruthy();
    expect(JSON.parse(screen.getByTestId('runner-config').textContent ?? '')).toEqual({
      selectedIds: ['bad'],
      environmentId: 'env-1',
      iterations: 2,
      delayMs: 50,
      stopOnFailure: true,
      retention: 'metadata',
      usedDataFile: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'close runner' }));
    expect(screen.queryByTestId('runner')).toBeNull();
  });

  it('reruns a single request from a legacy run without configuration', () => {
    useCollectionRunStore.setState({ runs: [collectionRun()] });
    render(<RunsPanel />);
    fireEvent.click(screen.getByTitle('Smoke'));
    fireEvent.click(screen.getAllByRole('button', { name: /Run request/ })[0]!);
    expect(JSON.parse(screen.getByTestId('runner-config').textContent ?? '')).toEqual({
      selectedIds: ['ok'],
    });
  });

  it('clears collection runs after confirmation', () => {
    useCollectionRunStore.setState({ runs: [collectionRun()] });
    render(<RunsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear collection runs' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Clear collection runs?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear collection runs' }));
    expect(useCollectionRunStore.getState().runs).toEqual([]);
  });
});
