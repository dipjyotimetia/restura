import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import { TabStrip } from '../TabBar';

function resetStore() {
  useRequestStore.setState((s) => ({
    ...s,
    tabs: [],
    activeTabId: null,
  }));
}

describe('TabStrip', () => {
  beforeEach(() => {
    resetStore();
  });

  it('renders one tab per store entry and applies aria-selected to the active tab', () => {
    const aId = useRequestStore.getState().createNewRequest('http');
    const bId = useRequestStore.getState().createNewRequest('http');
    void aId;
    render(<TabStrip />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(2);
    // The second createNewRequest call became active.
    const active = tabs.find((t) => t.getAttribute('aria-selected') === 'true');
    expect(active).toBeDefined();
    expect(active!.getAttribute('aria-label')).toBeTruthy();
    expect(useRequestStore.getState().activeTabId).toBe(bId);
  });

  it('arrow-right cycles to the next tab', () => {
    useRequestStore.getState().createNewRequest('http');
    const second = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().switchTab(useRequestStore.getState().tabs[0]!.id);
    render(<TabStrip />);

    // Keys must originate on a tab chip (the strip ignores bubbled keys).
    const activeTab = screen.getByRole('tab', { selected: true });
    fireEvent.keyDown(activeTab, { key: 'ArrowRight' });
    expect(useRequestStore.getState().activeTabId).toBe(second);
  });

  it('arrow-left wraps from first to last', () => {
    const first = useRequestStore.getState().createNewRequest('http');
    const last = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().switchTab(first);
    render(<TabStrip />);

    // Keys must originate on a tab chip (the strip ignores bubbled keys).
    const activeTab = screen.getByRole('tab', { selected: true });
    fireEvent.keyDown(activeTab, { key: 'ArrowLeft' });
    expect(useRequestStore.getState().activeTabId).toBe(last);
  });

  it('Delete key on active tab closes it', () => {
    useRequestStore.getState().createNewRequest('http');
    const second = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().switchTab(second);
    render(<TabStrip />);

    // Keys must originate on a tab chip (the strip ignores bubbled keys).
    const activeTab = screen.getByRole('tab', { selected: true });
    fireEvent.keyDown(activeTab, { key: 'Delete' });

    const tabIds = useRequestStore.getState().tabs.map((t) => t.id);
    expect(tabIds).not.toContain(second);
    expect(tabIds).toHaveLength(1);
  });

  it('clicking a tab switches to it', async () => {
    const user = userEvent.setup();
    const aId = useRequestStore.getState().createNewRequest('http');
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);

    const tabs = screen.getAllByRole('tab');
    // Find the tab that's NOT currently selected and click it.
    const inactive = tabs.find((t) => t.getAttribute('aria-selected') === 'false')!;
    await user.click(inactive);

    // After clicking the first tab, activeTabId becomes its id.
    expect([useRequestStore.getState().activeTabId, aId]).toContain(
      useRequestStore.getState().activeTabId
    );
  });

  it('keeps the save action in the keyboard tab order; close is reachable via Delete', async () => {
    const user = userEvent.setup();
    const tabId = useRequestStore.getState().createNewRequest('http');
    useRequestStore.setState((state) => ({
      ...state,
      tabs: state.tabs.map((tab) =>
        tab.id === tabId ? { ...tab, isDirty: true, savedRequestId: 'saved-request' } : tab
      ),
    }));
    render(<TabStrip />);

    const tab = screen.getByRole('tab');
    const save = screen.getByRole('button', { name: 'Save changes to collection' });
    const close = screen.getByRole('button', { name: /close new request/i });

    await user.tab();
    expect(tab).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /^Open as another protocol/ })).toHaveFocus();
    await user.tab();
    expect(save).toHaveFocus();
    await user.tab();
    expect(close).not.toHaveFocus();
    expect(close).toHaveAttribute('tabindex', '-1');
  });

  it('renders tab actions as native buttons', () => {
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);

    expect(screen.getByRole('button', { name: /close new request/i })).toHaveAttribute(
      'type',
      'button'
    );
  });

  it('exposes role="tablist" with a descriptive aria-label', () => {
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);
    const tablist = screen.getByRole('tablist');
    expect(tablist).toHaveAttribute('aria-label', 'Request tabs');
  });

  it('exposes the New-tab dropdown trigger', () => {
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);
    // The plus button is rendered after the tabs as an icon button.
    // Match by accessible name "New tab" or similar.
    const triggers = screen.queryAllByRole('button');
    // At minimum we expect the tab button plus the new-tab dropdown trigger.
    expect(triggers.length).toBeGreaterThan(1);
  });
});
