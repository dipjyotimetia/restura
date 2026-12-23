import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const networkConsoleProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('@/features/http/components/NetworkConsole', () => ({
  default: (props: Record<string, unknown>) => {
    networkConsoleProps.last = props;
    return <div data-testid="network-console" />;
  },
}));

import { type ConsoleEntry, useConsoleStore } from '@/store/useConsoleStore';
import ConsoleDrawer from '../ConsoleDrawer';
import { ConsoleToggle } from '../ConsoleToggle';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);

function entry(status: number, ageMs: number, protocol: ConsoleEntry['protocol'] = 'http') {
  return {
    id: `${status}-${ageMs}-${protocol}`,
    timestamp: NOW - ageMs,
    protocol,
    request: { method: 'GET', url: 'https://x', headers: {} },
    response: {
      id: 'r',
      requestId: 'q',
      status,
      statusText: '',
      headers: {},
      body: '',
      size: 0,
      time: 1,
    },
    requestSize: 0,
  } as unknown as ConsoleEntry;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  networkConsoleProps.last = null;
  useConsoleStore.setState({ entries: [], isExpanded: false });
});

afterEach(() => {
  vi.useRealTimers();
});

it('counts a script result that arrived while the console was closed as the newest', () => {
  useConsoleStore.setState({ entries: [entry(200, 1)], selectedEntryId: entry(200, 1).id });
  const { rerender } = render(<ConsoleDrawer scriptLogs={[]} />);
  rerender(<ConsoleDrawer scriptLogs={[{ type: 'log', message: 'skipped send', timestamp: 1 }]} />);
  act(() => useConsoleStore.setState({ isExpanded: true }));
  expect(networkConsoleProps.last?.liveScriptsNewer).toBe(true);
});

describe('ConsoleToggle summary', () => {
  it('shows a zero total and no status classes when empty', () => {
    render(<ConsoleToggle />);
    expect(screen.getByText('0 total entries')).toBeInTheDocument();
    expect(screen.queryByText(/last:/)).toBeNull();
    expect(screen.queryByText(/ ok$/)).toBeNull();
  });

  it('says so when capture is paused', () => {
    useConsoleStore.setState({ captureEnabled: false });
    render(<ConsoleToggle />);
    expect(screen.getByText('paused')).toBeInTheDocument();
    act(() => useConsoleStore.setState({ captureEnabled: true }));
    expect(screen.queryByText('paused')).toBeNull();
  });

  it('counts ok / redirect / errored entries and shows the newest status', () => {
    useConsoleStore.setState({
      entries: [entry(201, 2_000), entry(200, 10_000), entry(302, 0), entry(404, 0), entry(0, 0)],
    });
    render(<ConsoleToggle />);
    expect(screen.getByText('5 total entries')).toBeInTheDocument();
    expect(screen.getByText('2 ok')).toBeInTheDocument();
    expect(screen.getByText('1 redirect')).toBeInTheDocument();
    expect(screen.getByText('2 errored')).toBeInTheDocument();
    expect(screen.getByText('2 err')).toBeInTheDocument();
    expect(screen.getByText(/last:/)).toHaveTextContent('last: 201 · just now');
  });

  it('labels a network failure as ERR and omits zero classes', () => {
    useConsoleStore.setState({ entries: [entry(0, 30_000)] });
    render(<ConsoleToggle />);
    expect(screen.getByText(/last:/)).toHaveTextContent('last: ERR · 30s ago');
    expect(screen.queryByText('0 ok')).toBeNull();
    expect(screen.queryByText('0 redirect')).toBeNull();
  });

  it.each([
    [5 * 60_000, '5m ago'],
    [3 * 3_600_000, '3h ago'],
    [2 * 86_400_000, '2d ago'],
  ])('formats a %ims-old last entry as "%s"', (age, label) => {
    useConsoleStore.setState({ entries: [entry(200, age)] });
    render(<ConsoleToggle />);
    expect(screen.getByText(/last:/)).toHaveTextContent(`last: 200 · ${label}`);
  });

  it('maps gRPC status codes to HTTP-like classes', () => {
    useConsoleStore.setState({ entries: [entry(0, 0, 'grpc')] });
    render(<ConsoleToggle />);
    expect(screen.getByText('1 ok')).toBeInTheDocument();
  });

  it('expands on click into the NetworkConsole, forwarding only provided props', () => {
    const onClearScripts = vi.fn();
    const tests = [{ name: 't', passed: true }];
    const { unmount } = render(
      <>
        <ConsoleDrawer tests={tests} onClearScripts={onClearScripts} />
        <ConsoleToggle />
      </>
    );
    expect(screen.queryByTestId('network-console')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Console/ }));
    expect(useConsoleStore.getState().isExpanded).toBe(true);
    expect(screen.getByTestId('network-console')).toBeInTheDocument();
    expect(networkConsoleProps.last).toEqual({
      scriptLogs: [],
      liveScriptsNewer: false,
      tests,
      onClearScripts,
    });
    const toggle = screen.getByRole('button', { name: /Console/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(screen.queryByTestId('network-console')).toBeNull();
    act(() => useConsoleStore.getState().setExpanded(true));
    unmount();

    render(<ConsoleDrawer />);
    expect(networkConsoleProps.last).toEqual({ scriptLogs: [], liveScriptsNewer: false });
  });
});
