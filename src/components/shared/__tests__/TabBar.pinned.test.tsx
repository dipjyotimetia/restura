import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { TabBar } from '../TabBar';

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

describe('TabBar pinned tabs', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false, closedTabs: [] });
    for (const n of ['A', 'B', 'C']) useRequestStore.getState().openTab(makeHttp(n));
  });

  it('pins from the context menu: moves first, shows the pin, hides the close button', async () => {
    const user = userEvent.setup();
    render(<TabBar />);
    fireEvent.contextMenu(screen.getByRole('tab', { name: /^C/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Pin tab' }));

    expect(tabNames()).toEqual(['C', 'A', 'B']);
    expect(screen.getByRole('tab', { name: 'C, pinned' })).toBeInTheDocument();
    expect(screen.getAllByTestId('tab-pin-icon')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'close C' })).toBeNull();
    expect(screen.getByRole('button', { name: 'close A' })).toBeInTheDocument();
  });

  it('keeps pinned tabs through Close all and can unpin', async () => {
    const user = userEvent.setup();
    useRequestStore.getState().togglePinTab(useRequestStore.getState().tabs[0]!.id);
    render(<TabBar />);

    fireEvent.contextMenu(screen.getByRole('tab', { name: /^B/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Close all' }));
    expect(tabNames()).toEqual(['A']);

    fireEvent.contextMenu(screen.getByRole('tab', { name: 'A, pinned' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Unpin tab' }));
    expect(useRequestStore.getState().tabs[0]?.pinned).toBeUndefined();
    expect(screen.queryByTestId('tab-pin-icon')).toBeNull();
  });

  it('disables Close others when every other tab is pinned', async () => {
    const { tabs, togglePinTab } = useRequestStore.getState();
    togglePinTab(tabs[0]!.id);
    togglePinTab(tabs[1]!.id);
    render(<TabBar />);

    fireEvent.contextMenu(screen.getByRole('tab', { name: /^C/ }));
    expect(await screen.findByRole('menuitem', { name: 'Close others' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByRole('menuitem', { name: 'Close all' })).not.toHaveAttribute(
      'aria-disabled'
    );
  });

  it('disables Close all when every tab is pinned', async () => {
    for (const t of useRequestStore.getState().tabs) useRequestStore.getState().togglePinTab(t.id);
    render(<TabBar />);

    fireEvent.contextMenu(screen.getByRole('tab', { name: 'A, pinned' }));
    expect(await screen.findByRole('menuitem', { name: 'Close all' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });

  it('does not offer to move a tab across the pinned boundary', async () => {
    useRequestStore.getState().togglePinTab(useRequestStore.getState().tabs[0]!.id);
    render(<TabBar />);
    fireEvent.contextMenu(screen.getByRole('tab', { name: /^B/ }));
    expect(await screen.findByRole('menuitem', { name: 'Move left' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
  });
});
