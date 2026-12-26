import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionRunResult } from '@/features/collections/lib/collectionRunner';
import { useCollectionRunStore } from '@/store/useCollectionRunStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { type LoadTestRun, useLoadTestStore } from '@/store/useLoadTestStore';
import { useMockStore } from '@/store/useMockStore';
import { useRequestStore } from '@/store/useRequestStore';
import { useUiStore } from '@/store/useUiStore';
import { RunsPanel } from '../RunsPanel';

const platform = vi.hoisted(() => ({
  electron: true,
  api: null as null | { mock?: { stop: ReturnType<typeof vi.fn> } },
}));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
  getElectronAPI: () => platform.api,
}));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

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

const loadRun: LoadTestRun = {
  id: 'lr1',
  method: 'POST',
  url: 'https://api.test/items',
  requestName: 'Create',
  request: {
    id: 'req',
    name: 'Create',
    type: 'http',
    method: 'POST',
    url: 'https://api.test/items',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
  iterations: 53,
  concurrency: 5,
  stopped: false,
  stats: {
    count: 50,
    errors: 3,
    min: 1,
    max: 9,
    mean: 4,
    p50: 4.2,
    p90: 7,
    p95: 8.4,
    p99: 9,
    rps: 25,
  },
  rps: 25.4,
  completedAt: Date.now(),
};

describe('RunsPanel', () => {
  beforeEach(() => {
    platform.electron = true;
    platform.api = null;
    toast.success.mockReset();
    toast.error.mockReset();
    useMockStore.setState({ status: { running: false }, routes: [] });
    useLoadTestStore.setState({ runs: [] });
    useCollectionRunStore.setState({ runs: [] });
    useCollectionStore.setState({ collections: [] });
    useUiStore.setState({ loadTestOpen: false });
    useRequestStore.setState({ tabs: [], activeTabId: null });
  });

  it('offers the two ways to start a run, and nothing about a mock server that is off', () => {
    useCollectionStore.setState({ collections: [{ id: 'c1', name: 'API', items: [] }] });
    useRequestStore.getState().openTab(loadRun.request);
    render(<RunsPanel />);
    expect(screen.getByRole('button', { name: 'Run a collection' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Run load test' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Mock server' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Clear/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull();
  });

  it('hides collection runs while there is no collection and no run', () => {
    render(<RunsPanel />);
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

  it('says how long load test runs are kept, once there is one', () => {
    render(<RunsPanel />);
    expect(screen.queryByText('Kept until you close Restura')).toBeNull();
    act(() => useLoadTestStore.setState({ runs: [loadRun] }));
    expect(screen.getByText('Kept until you close Restura')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run load test' })).toBeNull();
  });

  it('starts a load test only while an HTTP request is open', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    render(<RunsPanel />);
    expect(screen.getByText('No runs yet')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Load tests' })).toBeNull();

    act(() => {
      useRequestStore.getState().openTab(loadRun.request);
    });
    expect(screen.queryByText('No runs yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run load test' }));
    expect(useUiStore.getState().loadTestOpen).toBe(true);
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

  it('lists served routes and copies the base URL', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    useMockStore.setState({
      status: { running: true, baseUrl: 'http://127.0.0.1:4010', port: 4010 },
      routes: [{ method: 'GET', path: '/users' }],
    });
    const { unmount } = render(<RunsPanel />);
    expect(screen.queryByText('stub')).toBeNull();
    expect(screen.queryByRole('button', { name: 'About stub routes' })).toBeNull();
    expect(screen.getByText('/users')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Copy mock server URL http://127.0.0.1:4010' })
    );
    expect(writeText).toHaveBeenCalledWith('http://127.0.0.1:4010');
    expect(toast.success).toHaveBeenCalledWith('Base URL copied');
    unmount();

    useMockStore.setState({
      status: { running: true, baseUrl: 'http://127.0.0.1:4010', port: 4010 },
      routes: [
        { method: 'GET', path: '/a' },
        { method: 'POST', path: '/b', stub: true },
      ],
    });
    render(<RunsPanel />);
    expect(screen.getByText('stub')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'About stub routes' })).toBeTruthy();
  });

  it('does not copy when the running server has no base URL', () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    useMockStore.setState({ status: { running: true }, routes: [] });
    render(<RunsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy mock server URL' }));
    expect(writeText).not.toHaveBeenCalled();
  });

  it('stops the mock server through the desktop API', async () => {
    const stop = vi.fn().mockResolvedValue({ ok: true, status: { running: false } });
    platform.api = { mock: { stop } };
    useMockStore.setState({
      status: { running: true, baseUrl: 'http://x', port: 1 },
      routes: [{ method: 'GET', path: '/a' }],
    });
    render(<RunsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Mock server stopped'));
    expect(useMockStore.getState().status).toEqual({ running: false });
    expect(useMockStore.getState().routes).toEqual([]);
  });

  it('reports a failed stop and keeps the server state', async () => {
    const stop = vi.fn().mockResolvedValue({ ok: false, error: 'port busy' });
    platform.api = { mock: { stop } };
    useMockStore.setState({ status: { running: true, baseUrl: 'http://x', port: 1 }, routes: [] });
    render(<RunsPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Failed to stop mock server: port busy')
    );
    expect(useMockStore.getState().status.running).toBe(true);
  });

  it('stop is a no-op without the mock API', async () => {
    platform.api = {};
    useMockStore.setState({ status: { running: true, baseUrl: 'http://x', port: 1 }, routes: [] });
    render(<RunsPanel />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop/ }));
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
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

  it('renders load-test stats, reruns, and clears load runs after confirmation', () => {
    const openTab = vi.spyOn(useRequestStore.getState(), 'openTab');
    useLoadTestStore.setState({
      runs: [loadRun, { ...loadRun, id: 'lr2', stats: { ...loadRun.stats, errors: 0 } }],
    });
    render(<RunsPanel />);
    expect(screen.getAllByText('25 rps')).toHaveLength(2);
    expect(screen.getAllByText('p50 4')).toHaveLength(2);
    expect(screen.getAllByText('p95 8')).toHaveLength(2);
    expect(screen.getAllByText(/3 failed/)).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Re-run load test' })[0]!);
    expect(openTab).toHaveBeenCalledWith(loadRun.request, { switchTo: true });
    expect(useUiStore.getState()).toMatchObject({
      loadTestOpen: true,
      loadTestSetup: { iterations: 53, concurrency: 5 },
    });

    fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Clear load test runs?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(useLoadTestStore.getState().runs).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Clear/ }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear load test runs' })
    );
    expect(useLoadTestStore.getState().runs).toEqual([]);
    openTab.mockRestore();
  });

  it('counts everything a run sent, and says when it was stopped or never succeeded', () => {
    useLoadTestStore.setState({
      runs: [
        {
          ...loadRun,
          iterations: 100,
          stopped: true,
          stats: { ...loadRun.stats, count: 0, errors: 50, p50: 0, p95: 0, p99: 0 },
        },
      ],
    });
    render(<RunsPanel />);
    expect(screen.getByText('50 of 100 sent')).toBeInTheDocument();
    expect(screen.getByText('50 failed')).toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.getByText('p50 –')).toBeInTheDocument();
  });

  it('re-runs in the tab the run came from, and in a new one once that was edited', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    const { openTab, updateRequestForTab } = useRequestStore.getState();
    const source = openTab(loadRun.request);
    openTab({ ...loadRun.request, id: 'other', name: 'Other', url: 'https://other.test' });
    useLoadTestStore.setState({ runs: [loadRun] });
    render(<RunsPanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-run load test' }));
    expect(useRequestStore.getState().tabs).toHaveLength(2);
    expect(useRequestStore.getState().activeTabId).toBe(source);

    updateRequestForTab(source, { url: 'https://api.test/changed' });
    fireEvent.click(screen.getByRole('button', { name: 'Re-run load test' }));
    const { tabs, activeTabId } = useRequestStore.getState();
    expect(tabs).toHaveLength(3);
    expect(tabs.find((tab) => tab.id === activeTabId)?.request).toMatchObject({
      url: 'https://api.test/items',
    });
  });
});
