import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SseRequest } from '@/types';

const h = vi.hoisted(() => ({ run: vi.fn(), toastError: vi.fn() }));
vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: h.run }),
}));
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => h.toastError(...a) } }));

import { SseScriptsBar } from '@/features/sse/components/SseScriptsBar';
import { useRequestStore } from '@/store/useRequestStore';

const request: SseRequest = {
  id: 'sse-1',
  name: 'Stream',
  type: 'sse',
  url: 'https://stream.example.com/events',
  headers: [],
  params: [],
  auth: { type: 'none' },
  testScript: "rs.test('ok', () => {});",
};

/** What the bar says about a run: nothing until this tab has made one. */
const RUN_STATUS = /Last run|Capturing events/;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const response = (patch: Record<string, unknown>) => ({
  response: { status: 200, statusText: 'OK', size: 2048, time: 1200, ...patch },
});

function renderBar(beforeRun: () => Promise<boolean> = async () => true) {
  const onChange = vi.fn();
  render(<SseScriptsBar request={request} onChange={onChange} beforeRun={beforeRun} />);
  return { onChange, runButton: () => screen.getByRole('button', { name: 'Run test script' }) };
}

const setActiveTab = (activeTabId: string | null) =>
  act(() => {
    useRequestStore.setState({ activeTabId });
  });

describe('SseScriptsBar (#899)', () => {
  beforeEach(() => {
    h.run.mockReset();
    h.toastError.mockReset();
    useRequestStore.setState({ tabs: [], activeTabId: 'tab-a', isLoading: false });
  });

  it('does nothing without an active tab', async () => {
    useRequestStore.setState({ activeTabId: null });
    const beforeRun = vi.fn(async () => true);
    const { runButton } = renderBar(beforeRun);

    fireEvent.click(runButton());

    await act(async () => {});
    expect(beforeRun).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
    expect(screen.queryByText(RUN_STATUS)).toBeNull();
  });

  it('does not run when the pre-run check refuses', async () => {
    const beforeRun = vi.fn(async () => false);
    const { runButton } = renderBar(beforeRun);

    fireEvent.click(runButton());

    await waitFor(() => expect(beforeRun).toHaveBeenCalledTimes(1));
    expect(h.run).not.toHaveBeenCalled();
    expect(runButton()).not.toBeDisabled();
  });

  it('shows the capture while it runs, then the size and time of the last run', async () => {
    const pending = deferred<ReturnType<typeof response>>();
    h.run.mockReturnValue(pending.promise);
    const { runButton } = renderBar();

    fireEvent.click(runButton());

    expect(await screen.findByText('Capturing events for 5 s…')).toBeInTheDocument();
    expect(runButton()).toBeDisabled();
    expect(h.run).toHaveBeenCalledWith(request, 'sse');

    await act(async () => pending.resolve(response({})));

    expect(await screen.findByText('Last run: 2 KB of event data in 1.20s')).toBeInTheDocument();
    expect(runButton()).not.toBeDisabled();
  });

  it('shows a failed run with its status text, or "no response" without one', async () => {
    h.run.mockResolvedValueOnce(response({ status: 0, statusText: 'Connection refused' }));
    h.run.mockResolvedValueOnce(response({ status: 0, statusText: '' }));
    const { runButton } = renderBar();

    fireEvent.click(runButton());
    expect(await screen.findByText('Last run failed: Connection refused')).toBeInTheDocument();

    fireEvent.click(runButton());
    expect(await screen.findByText('Last run failed: no response')).toBeInTheDocument();
  });

  it('toasts a run that throws, but not one that was cancelled', async () => {
    h.run.mockRejectedValueOnce(new Error('Unknown protocol: sse'));
    h.run.mockRejectedValueOnce('stream closed');
    h.run.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
    const { runButton } = renderBar();

    fireEvent.click(runButton());
    await waitFor(() => expect(h.toastError).toHaveBeenCalledTimes(1));
    expect(h.toastError).toHaveBeenLastCalledWith('SSE run failed', {
      description: 'Unknown protocol: sse',
    });

    await waitFor(() => expect(runButton()).not.toBeDisabled());
    fireEvent.click(runButton());
    await waitFor(() => expect(h.toastError).toHaveBeenCalledTimes(2));
    expect(h.toastError).toHaveBeenLastCalledWith('SSE run failed', {
      description: 'stream closed',
    });

    await waitFor(() => expect(runButton()).not.toBeDisabled());
    fireEvent.click(runButton());
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(runButton()).not.toBeDisabled());
    expect(h.toastError).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(RUN_STATUS)).toBeNull();
  });

  it('keeps the running state and last run with the tab that started it', async () => {
    const runA = deferred<ReturnType<typeof response>>();
    const runB = deferred<ReturnType<typeof response>>();
    h.run.mockReturnValueOnce(runA.promise).mockReturnValueOnce(runB.promise);
    const { runButton } = renderBar();

    fireEvent.click(runButton());
    expect(await screen.findByText('Capturing events for 5 s…')).toBeInTheDocument();

    // Another tab is not running: its Run is enabled and starts its own capture.
    setActiveTab('tab-b');
    expect(screen.queryByText(RUN_STATUS)).toBeNull();
    expect(runButton()).not.toBeDisabled();
    fireEvent.click(runButton());
    expect(await screen.findByText('Capturing events for 5 s…')).toBeInTheDocument();

    // Tab A's run ending leaves tab B's capture running.
    await act(async () => runA.resolve(response({ size: 1024, time: 300 })));
    expect(screen.getByText('Capturing events for 5 s…')).toBeInTheDocument();
    expect(runButton()).toBeDisabled();

    await act(async () => runB.resolve(response({ status: 0, statusText: 'Timed out' })));
    expect(await screen.findByText('Last run failed: Timed out')).toBeInTheDocument();

    // Only the latest run's text is kept, and only for the tab that made it.
    setActiveTab('tab-a');
    expect(screen.queryByText(RUN_STATUS)).toBeNull();
    setActiveTab('tab-b');
    expect(screen.getByText('Last run failed: Timed out')).toBeInTheDocument();
  });

  it('disables Run for a request without a URL', () => {
    const onChange = vi.fn();
    render(
      <SseScriptsBar
        request={{ ...request, url: '  ' }}
        onChange={onChange}
        beforeRun={async () => true}
      />
    );
    expect(screen.getByRole('button', { name: 'Run test script' })).toBeDisabled();
  });
});
