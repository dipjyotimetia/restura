import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { moveTab, TabBar } from '../TabBar';

const platform = vi.hoisted(() => ({ electron: true }));
vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return { ...actual, isElectron: () => platform.electron };
});

const makeHttp = (name: string): HttpRequest => ({
  id: `r-${name}`,
  name,
  type: 'http',
  method: 'GET',
  url: 'https://example.com/',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
});

const tabNames = () => useRequestStore.getState().tabs.map((t) => t.request.name);

describe('TabBar new-request split button', () => {
  beforeEach(() => {
    platform.electron = true;
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
  });

  it('opens an HTTP request straight from the main part', async () => {
    const user = userEvent.setup();
    render(<TabBar />);
    await user.click(screen.getByRole('button', { name: 'New HTTP request' }));
    const tabs = useRequestStore.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.request.type).toBe('http');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens the protocol picker from the caret', async () => {
    const user = userEvent.setup();
    const onChangeMode = vi.fn();
    render(<TabBar onChangeMode={onChangeMode} />);
    await user.click(screen.getByRole('button', { name: 'Choose request protocol' }));
    expect(
      screen.getAllByRole('menuitem').map((el) => el.getAttribute('aria-label'))
    ).toMatchInlineSnapshot(`
        [
          "HTTP",
          "GraphQL",
          "gRPC",
          "WebSocket",
          "Socket.IO",
          "SSE",
          "MCP",
          "Kafka",
          "MQTT",
        ]
      `);
    await user.click(screen.getByRole('menuitem', { name: 'WebSocket' }));
    expect(onChangeMode).toHaveBeenCalledWith('websocket');
  });
});

describe('TabBar keyboard reordering', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    for (const n of ['A', 'B', 'C']) useRequestStore.getState().openTab(makeHttp(n));
  });

  it('opens the focused tab with Enter and leaves Ctrl/Cmd+Enter to Send', () => {
    render(<TabBar />);
    const first = screen.getByRole('tab', { name: /^A/ });
    // fireEvent returns false when a handler took the key.
    expect(fireEvent.keyDown(first, { key: 'Enter', ctrlKey: true })).toBe(true);
    expect(useRequestStore.getState().tabs[0]?.id).not.toBe(useRequestStore.getState().activeTabId);
    expect(fireEvent.keyDown(first, { key: 'Enter' })).toBe(false);
    expect(useRequestStore.getState().tabs[0]?.id).toBe(useRequestStore.getState().activeTabId);
  });

  it('moves a tab left and right from the context menu', async () => {
    const user = userEvent.setup();
    render(<TabBar />);
    fireEvent.contextMenu(screen.getByRole('tab', { name: /^B/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Move left' }));
    expect(tabNames()).toEqual(['B', 'A', 'C']);

    fireEvent.contextMenu(screen.getByRole('tab', { name: /^B/ }));
    expect(await screen.findByRole('menuitem', { name: 'Move left' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    await user.click(screen.getByRole('menuitem', { name: 'Move right' }));
    expect(tabNames()).toEqual(['A', 'B', 'C']);
  });

  it('moveTab moves the active tab and clamps at the edges', () => {
    const { tabs } = useRequestStore.getState();
    const c = tabs[2]!.id;
    moveTab(c, 1);
    expect(tabNames()).toEqual(['A', 'B', 'C']);
    moveTab(c, -1);
    expect(tabNames()).toEqual(['A', 'C', 'B']);
  });
});

describe('TabBar tablist key handling', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    for (const n of ['A', 'B']) useRequestStore.getState().openTab(makeHttp(n));
  });

  it('does not close or switch tabs on keys typed in the rename input', () => {
    render(<TabBar />);
    fireEvent.doubleClick(screen.getByText('B'));
    const input = screen.getByRole('textbox', { name: 'Rename request' });
    fireEvent.keyDown(input, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(tabNames()).toEqual(['A', 'B']);
    expect(useRequestStore.getState().activeTabId).toBe(useRequestStore.getState().tabs[1]!.id);
  });

  it('still closes the active tab on Delete from a tab chip', () => {
    render(<TabBar />);
    fireEvent.keyDown(screen.getByRole('tab', { name: /^B/ }), { key: 'Delete' });
    expect(tabNames()).toEqual(['A']);
  });
});
