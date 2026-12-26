import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openCookieManager } from '@/features/http/lib/openCookieManager';
import { takeDeferredCommand } from '@/lib/shared/deferredCommand';
import { onMenuEvent } from '@/lib/shared/platform';
import { AiLabShortcuts } from '../AiLabShortcuts';

const menu = new Map<string, Set<(...args: unknown[]) => void>>();
const choose = (event: string) => act(() => menu.get(event)?.forEach((run) => void run()));

vi.mock('@/components/shared/SettingsDrawer', () => ({
  default: ({ open, initialSection }: { open: boolean; initialSection: string }) =>
    open ? (
      <div role="dialog" data-state="open" aria-label={`Settings: ${initialSection}`} />
    ) : null,
}));

vi.mock('@/features/http/components/CookieManager/CookieManager', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Cookies" /> : null,
}));

const show = () =>
  render(
    <MemoryRouter initialEntries={['/ai-lab']}>
      <Routes>
        <Route path="/ai-lab" element={<AiLabShortcuts />} />
        <Route path="/" element={<p>workspace</p>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  window.history.replaceState(null, '', '#/ai-lab');
  menu.clear();
  window.electron = {
    isElectron: true,
    on: (event: string, run: () => void) => {
      menu.set(event, (menu.get(event) ?? new Set()).add(run));
      return () => menu.get(event)?.delete(run);
    },
  } as never;
  return () => {
    delete (window as { electron?: unknown }).electron;
  };
});

describe('AiLabShortcuts', () => {
  it('opens Settings and the shortcut list on top of the AI Lab', async () => {
    show();
    fireEvent.keyDown(document.body, { key: '/', ctrlKey: true });
    expect(await screen.findByRole('dialog', { name: 'Settings: shortcuts' })).toBeInTheDocument();
    // Behind that dialog the request workspace stays closed.
    choose('menu:new-request');
    expect(screen.queryByText('workspace')).toBeNull();
    choose('menu:settings');
    expect(await screen.findByRole('dialog', { name: 'Settings: general' })).toBeInTheDocument();
  });

  it('shows the Cookies dialog that Settings asks for', async () => {
    show();
    act(() => openCookieManager());
    expect(await screen.findByRole('dialog', { name: 'Cookies' })).toBeInTheDocument();
  });

  it('opens the palette in the request workspace', () => {
    show();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    expect(screen.getByText('workspace')).toBeInTheDocument();
    expect(takeDeferredCommand('palette')).toBe(true);
    expect(takeDeferredCommand('palette')).toBe(false);
  });

  it.each(['menu:new-request', 'menu:import', 'menu:export', 'menu:reopen-tab'])(
    'goes to the request workspace, which then runs %s once',
    async (event) => {
      show();
      choose(event);
      expect(screen.getByText('workspace')).toBeInTheDocument();
      const run = vi.fn();
      onMenuEvent(event, run);
      await waitFor(() => expect(run).toHaveBeenCalledOnce());
      onMenuEvent(event, run);
      await Promise.resolve();
      expect(run).toHaveBeenCalledOnce();
    }
  );
});
