import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import StatusBar from '../StatusBar';

type HistoryItem = ReturnType<typeof useHistoryStore.getState>['history'][number];

const renderBar = (props: React.ComponentProps<typeof StatusBar> = {}) =>
  render(
    <TooltipProvider>
      <StatusBar {...props} />
    </TooltipProvider>
  );
const sentToday = (count: number) =>
  useHistoryStore.setState({
    history: Array.from({ length: count }, () => ({ timestamp: Date.now() }) as HistoryItem),
  });

beforeEach(() => {
  useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
  useHistoryStore.setState({ history: [] });
  useConsoleStore.setState({ entries: [], isExpanded: false });
});
afterEach(() => vi.unstubAllEnvs());

describe('StatusBar', () => {
  it('names the active environment, and says so when there is none', () => {
    const { unmount } = renderBar();
    expect(screen.getByRole('status')).toHaveTextContent('Environment: No environment');
    unmount();

    useEnvironmentStore.setState({
      environments: [{ id: 'e1', name: 'Staging', variables: [] }],
      activeEnvironmentId: 'e1',
    });
    const second = renderBar();
    expect(screen.getByRole('status')).toHaveTextContent('Environment: Staging');
    second.unmount();

    // The active environment was deleted.
    useEnvironmentStore.setState({ activeEnvironmentId: 'gone' });
    renderBar();
    expect(screen.getByRole('status')).toHaveTextContent('Environment: No environment');
  });

  it.each([
    [0, '0 requests'],
    [1, '1 request'],
    [2, '2 requests'],
  ])('counts %i sent today as "%s"', (count, label) => {
    sentToday(count);
    renderBar();
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('offers the console only when asked to, and opens it', () => {
    const { unmount } = renderBar();
    expect(screen.queryByRole('button', { name: /Console/ })).toBeNull();
    unmount();

    renderBar({ showConsole: true });
    fireEvent.click(screen.getByRole('button', { name: /Console/ }));
    expect(useConsoleStore.getState().isExpanded).toBe(true);
  });

  it.each([
    ['1.2.3', 'v1.2.3'],
    ['v1.2.3', 'v1.2.3'],
  ])('shows build version %s as %s', (stamped, label) => {
    vi.stubEnv('VITE_APP_VERSION', stamped);
    renderBar();
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('shows no version on an unstamped build', () => {
    vi.stubEnv('VITE_APP_VERSION', '');
    renderBar();
    expect(screen.queryByText(/^v\d/)).toBeNull();
  });

  it('opens the palette through the prop, or the global shortcut without one', () => {
    const onOpenCommandPalette = vi.fn();
    const { unmount } = renderBar({ onOpenCommandPalette });
    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(onOpenCommandPalette).toHaveBeenCalledOnce();
    unmount();

    const onKeyDown = vi.fn((event: KeyboardEvent) => event.key);
    document.addEventListener('keydown', onKeyDown);
    renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    document.removeEventListener('keydown', onKeyDown);
    expect(onKeyDown).toHaveReturnedWith('k');
  });
});
