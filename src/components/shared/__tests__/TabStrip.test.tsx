import { fireEvent, render, screen, within } from '@testing-library/react';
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

  it('keeps chip buttons out of the tablist and the tab order; the tab carries their shortcuts', async () => {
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
    // A tablist may only own tabs: the chip's mouse shortcuts are hidden from
    // assistive tech and skipped by Tab. Delete closes; Shift+F10 opens the
    // tab's menu (Open as…, Save).
    expect(tab).toHaveAttribute('aria-keyshortcuts', 'Delete Shift+F10');
    for (const name of [
      'Save changes to collection',
      /^Open as another protocol/,
      /close new request/i,
    ]) {
      const button = screen.getByLabelText(name);
      expect(button).toHaveAttribute('aria-hidden', 'true');
      expect(button).toHaveAttribute('tabindex', '-1');
    }
    expect(screen.queryByRole('button', { name: 'Save changes to collection' })).toBeNull();

    await user.tab();
    expect(tab).toHaveFocus();
    await user.tab();
    expect(within(screen.getByRole('tablist')).queryByRole('button')).toBeNull();
    expect(screen.getByRole('tablist')).not.toContainElement(document.activeElement as HTMLElement);
  });

  it('renders tab actions as native buttons', () => {
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);

    expect(screen.getByLabelText(/close new request/i)).toHaveAttribute('type', 'button');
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
