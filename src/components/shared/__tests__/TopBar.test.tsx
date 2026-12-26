import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TopBar from '../TopBar';

// platform module is consulted for the traffic-light slot on macOS Electron.
vi.mock('@/lib/shared/platform', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    isElectron: vi.fn(() => false),
    getPlatform: vi.fn(() => 'darwin'),
  };
});

import { getPlatform, isElectron } from '@/lib/shared/platform';

beforeEach(() => {
  vi.mocked(isElectron).mockReturnValue(false);
  vi.mocked(getPlatform).mockReturnValue('darwin');
});

describe('TopBar', () => {
  it('renders the application banner with the brand', () => {
    render(<TopBar />);
    const banner = screen.getByRole('banner', { name: /application chrome/i });
    expect(banner).toBeInTheDocument();
    expect(screen.getByText('Restura')).toBeInTheDocument();
  });

  it('The search field invokes onOpenCommandPalette', async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    render(<TopBar onOpenCommandPalette={handler} />);

    await user.click(screen.getByRole('button', { name: /open command palette/i }));
    expect(handler).toHaveBeenCalledOnce();
  });

  it('Settings button click invokes onOpenSettings', async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    render(<TopBar onOpenSettings={handler} />);

    await user.click(screen.getByRole('button', { name: /open settings/i }));
    expect(handler).toHaveBeenCalledOnce();
  });

  it('Report a bug button invokes onOpenBugReport', async () => {
    const user = userEvent.setup();
    const handler = vi.fn();
    render(<TopBar onOpenBugReport={handler} />);

    await user.click(screen.getByRole('button', { name: /report a bug/i }));
    expect(handler).toHaveBeenCalledOnce();
  });

  it('leaves the environment switch to the tab row', () => {
    render(<TopBar />);
    expect(screen.queryByRole('button', { name: /switch environment/i })).toBeNull();
  });

  it('offers the AI assistant on desktop only', () => {
    const { unmount } = render(<TopBar onToggleAi={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /AI/ })).toBeNull();
    unmount();
    vi.mocked(isElectron).mockReturnValue(true);
    render(<TopBar onToggleAi={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Toggle AI assistant' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open AI Lab' })).toBeInTheDocument();
  });

  it('offers the console only when asked to', () => {
    const { rerender } = render(<TopBar />);
    expect(screen.queryByRole('button', { name: /^Console/ })).toBeNull();
    rerender(<TopBar showConsole />);
    expect(screen.getByRole('button', { name: /^Console/ })).toBeInTheDocument();
  });

  it('drags the window by the bar, never by a control', () => {
    render(<TopBar showConsole onToggleSidebar={vi.fn()} />);
    const regionOf = (el: Element | null): string | undefined => {
      for (let node = el as HTMLElement | null; node; node = node.parentElement) {
        const value = (node.style as unknown as Record<string, string>)['WebkitAppRegion'];
        if (value) return value;
      }
      return undefined;
    };
    for (const button of screen.getAllByRole('button')) {
      expect(regionOf(button), button.getAttribute('aria-label') ?? '').toBe('no-drag');
    }
    expect(regionOf(screen.getByText('Restura'))).toBe('drag');
  });

  it('reserves no traffic-light slot outside macOS Electron', () => {
    vi.mocked(isElectron).mockReturnValue(false);
    vi.mocked(getPlatform).mockReturnValue('darwin');
    render(<TopBar />);
    expect(screen.queryByTestId('traffic-light-spacer')).toBeNull();
  });

  it('reserves space for the OS traffic lights on macOS Electron without drawing its own', () => {
    vi.mocked(isElectron).mockReturnValue(true);
    vi.mocked(getPlatform).mockReturnValue('darwin');
    const { container } = render(<TopBar />);
    // The OS paints the real controls — we only reserve space, never our own dots.
    expect(screen.getByTestId('traffic-light-spacer')).toBeInTheDocument();
    const dots = container.querySelectorAll('span.block.size-3.rounded-full');
    expect(dots).toHaveLength(0);
  });
});
