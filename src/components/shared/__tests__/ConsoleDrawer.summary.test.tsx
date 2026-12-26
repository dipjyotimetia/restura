import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const networkConsoleProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('@/features/http/components/NetworkConsole', () => ({
  default: (props: Record<string, unknown>) => {
    networkConsoleProps.last = props;
    return <div data-testid="network-console" />;
  },
}));

import { closeConsole, openConsole } from '@/features/http/components/NetworkConsole/consoleTab';
import { readUrlChoice, writeUrlChoice } from '@/hooks/useUrlChoice';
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
  writeUrlChoice('console', null);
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

describe('the console in the address', () => {
  const shown = () => screen.queryByTestId('network-console') !== null;

  it('opens for an address that names it, though it was closed last time', () => {
    writeUrlChoice('console', 'streams');
    render(<ConsoleDrawer />);
    expect(shown()).toBe(true);
    // The saved choice arrives after the first paint, and does not close it.
    act(() => useConsoleStore.setState({ isExpanded: false }));
    expect(shown()).toBe(true);
    expect(readUrlChoice('console')).toBe('streams');
  });

  it('stays closed without the key, unless it was open last time', () => {
    const { unmount } = render(<ConsoleDrawer />);
    expect(shown()).toBe(false);
    expect(readUrlChoice('console')).toBeNull();
    unmount();

    useConsoleStore.setState({ isExpanded: true });
    render(<ConsoleDrawer />);
    expect(shown()).toBe(true);
    expect(readUrlChoice('console')).not.toBeNull();
  });

  it('adds the key when it opens, removes it when it closes, and keeps the tab', () => {
    render(<ConsoleDrawer />);
    act(() => openConsole('network'));
    expect(readUrlChoice('console')).toBe('network');
    act(() => writeUrlChoice('console', 'messages'));
    act(() => closeConsole());
    expect(shown()).toBe(false);
    expect(readUrlChoice('console')).toBeNull();
    expect(useConsoleStore.getState().isExpanded).toBe(false);
    act(() => openConsole());
    expect(readUrlChoice('console')).toBe('messages');
    expect(useConsoleStore.getState().isExpanded).toBe(true);
  });
});

describe('ConsoleToggle', () => {
  const toggle = () => screen.getByRole('button', { name: /^Console/ });

  it('shows the icon alone while nothing failed', () => {
    useConsoleStore.setState({ entries: [entry(200, 1), entry(302, 0), entry(0, 0, 'grpc')] });
    render(<ConsoleToggle />);
    expect(toggle()).toHaveAccessibleName('Console');
    expect(toggle()).toHaveTextContent('');
  });

  it('says so when capture is paused', () => {
    useConsoleStore.setState({ captureEnabled: false });
    render(<ConsoleToggle />);
    expect(toggle()).toHaveTextContent('Paused');
    expect(toggle()).toHaveAccessibleName('Console, paused');
    act(() => useConsoleStore.setState({ captureEnabled: true }));
    expect(toggle()).toHaveAccessibleName('Console');
  });

  it('counts 4xx, 5xx and requests without a response as failed', () => {
    useConsoleStore.setState({ entries: [entry(201, 2_000), entry(404, 1), entry(0, 0)] });
    render(<ConsoleToggle />);
    expect(toggle()).toHaveTextContent('2 failed');
    expect(toggle()).toHaveAccessibleName('Console, 2 failed requests');
    act(() => useConsoleStore.setState({ entries: [entry(500, 0)] }));
    expect(toggle()).toHaveAccessibleName('Console, 1 failed request');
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
    fireEvent.click(toggle());
    expect(useConsoleStore.getState().isExpanded).toBe(true);
    expect(screen.getByTestId('network-console')).toBeInTheDocument();
    expect(networkConsoleProps.last).toEqual({
      scriptLogs: [],
      liveScriptsNewer: false,
      tests,
      onClearScripts,
    });
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(toggle()).toHaveAttribute('aria-controls', 'console-drawer-body');
    fireEvent.click(toggle());
    expect(screen.queryByTestId('network-console')).toBeNull();
    act(() => useConsoleStore.getState().setExpanded(true));
    unmount();

    render(<ConsoleDrawer />);
    expect(networkConsoleProps.last).toEqual({ scriptLogs: [], liveScriptsNewer: false });
  });
});
