import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';
import { CLOSE_ACTIVE_TAB_EVENT, TabStrip } from './TabBar';

const platform = vi.hoisted(() => ({ electron: true }));
const saveBack = vi.hoisted(() => ({ saveTabBackToCollection: vi.fn() }));

vi.mock('@/features/collections/lib/saveBack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/collections/lib/saveBack')>()),
  saveTabBackToCollection: saveBack.saveTabBackToCollection,
}));

vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return { ...actual, isElectron: () => platform.electron };
});

const makeHttp = (overrides: Partial<HttpRequest> = {}): HttpRequest => ({
  id: `r-${Math.random().toString(36).slice(2)}`,
  name: 'Test',
  type: 'http',
  method: 'GET',
  url: 'https://example.com/',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...overrides,
});

describe('TabBar', () => {
  beforeEach(() => {
    platform.electron = true;
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
  });

  it('renders the new-tab button when no tabs are open', () => {
    render(<TabStrip />);
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'New request' })).toBeInTheDocument();
  });

  it('draws the focus ring round the whole tab, in place of one round its label', () => {
    const request = makeHttp({ name: 'Plain' });
    useRequestStore.setState({ tabs: [{ id: 't', request, isDirty: false }], activeTabId: 't' });
    render(<TabStrip />);
    const tab = screen.getByRole('tab', { name: 'Plain' });
    expect(tab).toHaveClass('outline-none!');
    expect(tab.parentElement?.className).toContain('has-[[role=tab]:focus-visible]:outline-2');
  });

  it('labels a saved GraphQL request tab GQL, not HTTP', () => {
    const gql = makeHttp({ name: 'Countries', method: 'POST', body: { type: 'graphql', raw: '' } });
    const plain = makeHttp({ name: 'Plain' });
    useRequestStore.setState({
      tabs: [
        { id: 'gql', request: gql, isDirty: false },
        { id: 'plain', request: plain, isDirty: false },
      ],
      activeTabId: 'plain',
    });
    render(<TabStrip />);
    const gqlTab = screen.getByRole('tab', { name: 'Countries' });
    expect(gqlTab).toHaveTextContent('GQL');
    expect(gqlTab).not.toHaveTextContent('HTTP');
  });

  it('lists Kafka by its full name', async () => {
    const user = userEvent.setup();
    render(<TabStrip />);

    await user.click(screen.getByRole('button', { name: 'New request' }));

    expect(screen.getByRole('menuitem', { name: 'Kafka' })).toBeInTheDocument();
  });

  it('lists the new-request menu in a fixed order with fixed labels', async () => {
    const user = userEvent.setup();
    render(<TabStrip />);
    await user.click(screen.getByRole('button', { name: 'New request' }));
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toMatchInlineSnapshot(`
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
  });

  it('shows Kafka and MQTT on web as disabled, desktop-only entries', async () => {
    platform.electron = false;
    const user = userEvent.setup();
    render(<TabStrip />);

    await user.click(screen.getByRole('button', { name: 'New request' }));

    for (const name of ['Kafka', 'MQTT']) {
      const item = screen.getByRole('menuitem', { name });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item).toHaveTextContent('Desktop only');
      // Not Radix-disabled (pointer-events: none would swallow the badge's
      // tooltip) — focusable but inert.
      expect(item).not.toHaveAttribute('data-disabled');
    }
    await user.click(screen.getByRole('menuitem', { name: 'Kafka' }));
    expect(useRequestStore.getState().tabs.some((t) => t.modeOverride === 'kafka')).toBe(false);
    expect(screen.getByRole('menuitem', { name: 'HTTP' })).not.toHaveAttribute('aria-disabled');
  });

  it('renders one button per open tab with the request name', () => {
    useRequestStore.getState().openTab(makeHttp({ name: 'Get user' }));
    render(<TabStrip />);
    expect(screen.getByRole('tab', { name: /Get user/ })).toBeInTheDocument();
  });

  it.each([
    ['websocket', 'WebSocket', 'WS'],
    ['socketio', 'Socket.IO', 'IO'],
    ['kafka', 'Kafka', 'Kafka'],
    ['mqtt', 'MQTT', 'MQTT'],
  ] as const)('titles a fresh %s tab "New request" and names its protocol', (mode, label, chip) => {
    useRequestStore.getState().openTabWithMode(mode);
    render(<TabStrip />);
    const tab = screen.getByRole('tab', { name: `New request, ${label}` });
    expect(tab).toBeVisible();
    expect(tab.textContent).toBe(`${chip}New request`);
  });

  it('keeps a fresh HTTP tab titled "New request"', () => {
    useRequestStore.getState().createNewRequest('http');
    render(<TabStrip />);
    expect(screen.getByRole('tab', { name: /New request/ })).toBeInTheDocument();
  });

  it('marks the active tab with aria-selected', () => {
    const a = useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    useRequestStore.getState().openTab(makeHttp({ name: 'B' }));
    // The newly opened tab is now active; switch back to A
    useRequestStore.getState().switchTab(a);
    render(<TabStrip />);
    const tabA = screen.getByRole('tab', { name: /A/ });
    const tabB = screen.getByRole('tab', { name: /B/ });
    expect(tabA).toHaveAttribute('aria-selected', 'true');
    expect(tabB).toHaveAttribute('aria-selected', 'false');
  });

  it('clicking a tab switches active', () => {
    const a = useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    useRequestStore.getState().openTab(makeHttp({ name: 'B' }));
    render(<TabStrip />);
    fireEvent.click(screen.getByRole('tab', { name: /A/ }));
    expect(useRequestStore.getState().activeTabId).toBe(a);
  });

  it('clicking the close button on a tab closes it', () => {
    useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    render(<TabStrip />);
    const closeBtn = screen.getByLabelText(/close A/i);
    fireEvent.click(closeBtn);
    expect(useRequestStore.getState().tabs).toHaveLength(0);
  });

  it('shows a dirty indicator when isDirty is true', () => {
    useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    useRequestStore.getState().setDirty(true);
    render(<TabStrip />);
    expect(screen.getByLabelText(/unsaved changes/i)).toBeInTheDocument();
  });

  it('does not show a dirty indicator when isDirty is false', () => {
    useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    render(<TabStrip />);
    expect(screen.queryByLabelText(/unsaved changes/i)).not.toBeInTheDocument();
  });

  it('drag-reorders tabs via native DnD', () => {
    const a = useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
    const b = useRequestStore.getState().openTab(makeHttp({ name: 'B' }));
    const c = useRequestStore.getState().openTab(makeHttp({ name: 'C' }));
    render(<TabStrip />);

    const tabA = screen.getByRole('tab', { name: /A/ });
    const tabC = screen.getByRole('tab', { name: /C/ });

    // Drag A onto C → expected order: B, C-with-A-before-it (A inserted at C's position)
    fireEvent.dragStart(tabA);
    fireEvent.dragOver(tabC);
    fireEvent.drop(tabC);
    fireEvent.dragEnd(tabA);

    const order = useRequestStore.getState().tabs.map((t) => t.id);
    // A moved from position 0 to position 2 (where C was); result: [B, A, C] OR [B, C, A]
    // depending on how the drop is interpreted. The contract: A is now at the position
    // where C was, so the resulting order should be [B, C, A] (A inserted AFTER C is wrong;
    // standard convention: A inserted AT C's index, pushing C to the right) OR equivalently
    // [B, A, C]. Pick one and stick with it.
    expect(order).toEqual([b, c, a]);
  });

  describe('closing a tab with unsaved changes', () => {
    const openDirtyTab = (name: string, savedRequestId?: string) => {
      const id = useRequestStore.getState().openTab(makeHttp({ name }));
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) =>
          t.id === id ? { ...t, isDirty: true, ...(savedRequestId ? { savedRequestId } : {}) } : t
        ),
      }));
      return id;
    };

    beforeEach(() => saveBack.saveTabBackToCollection.mockReset());

    it('"Save and close tab" writes a saved-request tab back, then closes it', async () => {
      const user = userEvent.setup();
      saveBack.saveTabBackToCollection.mockReturnValue(true);
      openDirtyTab('Bound', 'saved-1');
      render(<TabStrip />);

      await user.click(screen.getByLabelText(/close Bound/i));
      await user.click(screen.getByRole('button', { name: 'Save and close tab' }));

      expect(saveBack.saveTabBackToCollection).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Bound' }),
        'saved-1',
        expect.objectContaining({ savedRequestId: 'saved-1' }),
        // Runs if a newer version was replaced only after asking.
        expect.any(Function)
      );
      expect(useRequestStore.getState().tabs).toHaveLength(0);
    });

    it('offers Save changes on a clean tab linked to a Kafka preset (#984)', async () => {
      const user = userEvent.setup();
      saveBack.saveTabBackToCollection.mockReturnValue(true);
      const id = useRequestStore.getState().openTabWithMode('kafka');
      useRequestStore.getState().linkTabToSavedRequest(id, 'preset-1');
      render(<TabStrip />);

      fireEvent.contextMenu(screen.getAllByRole('tab')[0]!);
      await user.click(await screen.findByRole('menuitem', { name: 'Save changes' }));
      expect(saveBack.saveTabBackToCollection).toHaveBeenCalledWith(
        expect.anything(),
        'preset-1',
        expect.objectContaining({ id, modeOverride: 'kafka' })
      );
    });

    it('keeps the tab open when writing back fails', async () => {
      const user = userEvent.setup();
      saveBack.saveTabBackToCollection.mockReturnValue(false);
      openDirtyTab('Bound', 'saved-1');
      render(<TabStrip />);

      await user.click(screen.getByLabelText(/close Bound/i));
      await user.click(screen.getByRole('button', { name: 'Save and close tab' }));

      expect(useRequestStore.getState().tabs).toHaveLength(1);
      // The dialog stays open so the user can retry or pick another option.
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();

      saveBack.saveTabBackToCollection.mockReturnValue(true);
      await user.click(screen.getByRole('button', { name: 'Save and close tab' }));
      expect(useRequestStore.getState().tabs).toHaveLength(0);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('Save… on an unsaved tab hands off to the save dialog and leaves the tab open', async () => {
      const user = userEvent.setup();
      const onSaveToCollection = vi.fn();
      const id = openDirtyTab('Fresh');
      render(<TabStrip onSaveToCollection={onSaveToCollection} />);

      await user.click(screen.getByLabelText(/close Fresh/i));
      await user.click(screen.getByRole('button', { name: 'Save to collection…' }));

      expect(onSaveToCollection).toHaveBeenCalledWith(id);
      expect(saveBack.saveTabBackToCollection).not.toHaveBeenCalled();
      expect(useRequestStore.getState().tabs).toHaveLength(1);
    });

    it('closes a clean tab immediately, without asking', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'Clean' }));
      render(<TabStrip />);

      await user.click(screen.getByLabelText(/close Clean/i));

      expect(useRequestStore.getState().tabs).toHaveLength(0);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('asks first and keeps the tab when the user backs out', async () => {
      const user = userEvent.setup();
      openDirtyTab('Edited');
      render(<TabStrip />);

      await user.click(screen.getByLabelText(/close Edited/i));

      expect(screen.getByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
      expect(useRequestStore.getState().tabs).toHaveLength(1);

      await user.click(screen.getByRole('button', { name: 'Keep open' }));
      expect(useRequestStore.getState().tabs).toHaveLength(1);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('discards the tab only after the user confirms', async () => {
      const user = userEvent.setup();
      openDirtyTab('Edited');
      render(<TabStrip />);

      await user.click(screen.getByLabelText(/close Edited/i));
      await user.click(screen.getByRole('button', { name: 'Close without saving' }));

      expect(useRequestStore.getState().tabs).toHaveLength(0);
    });

    it('also guards the Delete-key shortcut', async () => {
      const user = userEvent.setup();
      openDirtyTab('Edited');
      render(<TabStrip />);

      screen.getByRole('tab', { name: /Edited/ }).focus();
      await user.keyboard('{Delete}');

      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(useRequestStore.getState().tabs).toHaveLength(1);
    });

    it('Close others asks before discarding unsaved edits in other tabs', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'Keep' }));
      openDirtyTab('Edited');
      render(<TabStrip />);

      fireEvent.contextMenu(screen.getByRole('tab', { name: /Keep/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Close others' }));

      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent('Edited');
      expect(useRequestStore.getState().tabs).toHaveLength(2);

      await user.click(screen.getByRole('button', { name: 'Keep open' }));
      expect(useRequestStore.getState().tabs).toHaveLength(2);

      fireEvent.contextMenu(screen.getByRole('tab', { name: /Keep/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Close others' }));
      await user.click(screen.getByRole('button', { name: 'Close 1 tab' }));
      expect(useRequestStore.getState().tabs.map((t) => t.request.name)).toEqual(['Keep']);
    });

    it('Close Tabs to the Right asks only about dirty tabs to the right', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'Left' }));
      const mid = useRequestStore.getState().openTab(makeHttp({ name: 'Mid' }));
      openDirtyTab('Right');
      useRequestStore.getState().switchTab(mid);
      render(<TabStrip />);

      fireEvent.contextMenu(screen.getByRole('tab', { name: /Mid/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Close tabs to the right' }));
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Right');
      await user.click(screen.getByRole('button', { name: 'Close 1 tab' }));
      expect(useRequestStore.getState().tabs.map((t) => t.request.name)).toEqual(['Left', 'Mid']);
    });

    it('disables Close Tabs to the Right on the last tab', async () => {
      useRequestStore.getState().openTab(makeHttp({ name: 'Only' }));
      render(<TabStrip />);
      fireEvent.contextMenu(screen.getByRole('tab', { name: /Only/ }));
      expect(
        await screen.findByRole('menuitem', { name: 'Close tabs to the right' })
      ).toHaveAttribute('data-disabled');
    });

    it('middle-click and the close-active-tab event close through the same prompt', () => {
      useRequestStore.getState().openTab(makeHttp({ name: 'Clean' }));
      openDirtyTab('Edited');
      render(<TabStrip />);

      fireEvent(
        screen.getByRole('tab', { name: /Clean/ }).parentElement as HTMLElement,
        new MouseEvent('auxclick', { bubbles: true, button: 1 })
      );
      expect(useRequestStore.getState().tabs.map((t) => t.request.name)).toEqual(['Edited']);

      act(() => {
        window.dispatchEvent(new Event(CLOSE_ACTIVE_TAB_EVENT));
      });
      expect(screen.getByRole('alertdialog')).toHaveTextContent('Edited');
      expect(useRequestStore.getState().tabs).toHaveLength(1);
    });

    it('Close All closes clean tabs immediately, without asking', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'A' }));
      useRequestStore.getState().openTab(makeHttp({ name: 'B' }));
      render(<TabStrip />);

      fireEvent.contextMenu(screen.getByRole('tab', { name: /^A/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Close all' }));

      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(useRequestStore.getState().tabs).toHaveLength(0);
    });
  });

  describe('Save to Collection availability', () => {
    it.each(['websocket', 'socketio'] as const)(
      'is enabled for %s tabs on web and desktop (connection items, #1209)',
      async (mode) => {
        platform.electron = false;
        try {
          const user = userEvent.setup();
          const onSaveToCollection = vi.fn();
          const id = useRequestStore.getState().openTabWithMode(mode);
          render(<TabStrip onSaveToCollection={onSaveToCollection} />);

          fireEvent.contextMenu(screen.getAllByRole('tab')[0]!);
          const item = await screen.findByRole('menuitem', { name: /Save to collection/ });
          expect(item).not.toHaveAttribute('data-disabled');
          await user.click(item);
          expect(onSaveToCollection).toHaveBeenCalledWith(id);
        } finally {
          platform.electron = true;
        }
      }
    );

    it.each(['kafka', 'mqtt'] as const)(
      'is enabled for %s tabs on desktop (connection presets, #984)',
      async (mode) => {
        const user = userEvent.setup();
        const onSaveToCollection = vi.fn();
        const id = useRequestStore.getState().openTabWithMode(mode);
        render(<TabStrip onSaveToCollection={onSaveToCollection} />);

        fireEvent.contextMenu(screen.getAllByRole('tab')[0]!);
        const item = await screen.findByRole('menuitem', { name: /Save to collection/ });
        expect(item).not.toHaveAttribute('data-disabled');
        await user.click(item);
        expect(onSaveToCollection).toHaveBeenCalledWith(id);
      }
    );

    it.each([
      ['kafka', 'Kafka'],
      ['mqtt', 'MQTT'],
    ] as const)('is desktop-only for %s tabs on the web build', async (mode, label) => {
      platform.electron = false;
      try {
        useRequestStore.getState().openTabWithMode(mode);
        render(<TabStrip onSaveToCollection={vi.fn()} />);
        fireEvent.contextMenu(screen.getAllByRole('tab')[0]!);
        const item = await screen.findByRole('menuitem', { name: /Save to collection/ });
        expect(item).toHaveAttribute('data-disabled');
        expect(item).toHaveAttribute(
          'aria-description',
          `${label} presets can only be saved from the Restura desktop app.`
        );
      } finally {
        platform.electron = true;
      }
    });

    it.each(['http', 'grpc', 'sse', 'mcp'] as const)('stays enabled for %s tabs', async (type) => {
      const user = userEvent.setup();
      const onSaveToCollection = vi.fn();
      const id = useRequestStore.getState().createNewRequest(type);
      render(<TabStrip onSaveToCollection={onSaveToCollection} />);

      fireEvent.contextMenu(screen.getAllByRole('tab')[0]!);
      const item = await screen.findByRole('menuitem', { name: /Save to collection/ });
      expect(item).not.toHaveAttribute('data-disabled');
      await user.click(item);
      expect(onSaveToCollection).toHaveBeenCalledWith(id);
    });

    it('offers the Save… hand-off when closing a dirty WebSocket tab (#1209)', async () => {
      const user = userEvent.setup();
      const id = useRequestStore.getState().openTabWithMode('websocket');
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) => (t.id === id ? { ...t, isDirty: true } : t)),
      }));
      render(<TabStrip onSaveToCollection={vi.fn()} />);

      await user.click(screen.getByLabelText(/^close /));
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save to collection…' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close without saving' })).toBeInTheDocument();
    });
  });

  describe('Open as', () => {
    it('opens a gRPC tab carrying the URL and leaves the source tab alone', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'Src', url: 'https://api.dev/v1' }));
      render(<TabStrip />);

      fireEvent.contextMenu(screen.getByRole('tab', { name: /Src/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Open as…' }));
      expect(screen.queryByRole('menuitem', { name: 'HTTP' })).toBeNull();
      expect(screen.getByRole('menuitem', { name: 'Kafka' })).toHaveTextContent('URL not carried');
      fireEvent.click(screen.getByRole('menuitem', { name: 'gRPC' }));

      const { tabs } = useRequestStore.getState();
      expect(tabs).toHaveLength(2);
      expect(useRequestStore.getState().getActiveTab()?.request).toMatchObject({
        type: 'grpc',
        url: 'https://api.dev/v1',
      });
      expect(tabs[0]?.request).toMatchObject({ type: 'http', url: 'https://api.dev/v1' });
    });

    it('opens connection modes through onChangeMode and seeds the WebSocket URL', async () => {
      const user = userEvent.setup();
      useRequestStore.getState().openTab(makeHttp({ name: 'Src', url: 'https://echo.dev/ws' }));
      render(
        <TabStrip onChangeMode={(mode) => void useRequestStore.getState().openTabWithMode(mode)} />
      );

      fireEvent.contextMenu(screen.getByRole('tab', { name: /Src/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Open as…' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /WebSocket/ }));

      const active = useRequestStore.getState().getActiveTab();
      expect(active?.modeOverride).toBe('websocket');
      const { useWebSocketStore } = await import('@/features/websocket/store/useWebSocketStore');
      const ws = useWebSocketStore.getState();
      expect(ws.connections[ws.connectionByTabId[active!.id]!]?.url).toBe('wss://echo.dev/ws');
    });
  });
});
