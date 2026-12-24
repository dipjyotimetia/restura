import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response as ApiResponse, GrpcRequest, HttpRequest } from '@/types';
import { useRequestStore } from '../useRequestStore';

const monacoLifecycleMocks = vi.hoisted(() => ({
  disposeRetainedMonacoModelsForOwner: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('@/lib/shared/monacoModelLifecycle', () => monacoLifecycleMocks);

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

const makeGrpc = (overrides: Partial<GrpcRequest> = {}): GrpcRequest => ({
  id: `r-${Math.random().toString(36).slice(2)}`,
  name: 'Test gRPC',
  type: 'grpc',
  methodType: 'unary',
  url: 'grpc.example.com',
  service: 'svc.Foo',
  method: 'Bar',
  metadata: [],
  message: '',
  auth: { type: 'none' },
  ...overrides,
});

const makeResponse = (requestId: string): ApiResponse => ({
  id: `res-${Math.random().toString(36).slice(2)}`,
  requestId,
  status: 200,
  statusText: 'OK',
  headers: {},
  body: '{}',
  size: 2,
  time: 50,
  timestamp: Date.now(),
});

describe('useRequestStore — tabs', () => {
  beforeEach(() => {
    monacoLifecycleMocks.disposeRetainedMonacoModelsForOwner.mockReset();
    useRequestStore.setState({
      tabs: [],
      activeTabId: null,
      isLoading: false,
      loadingTabIds: [],
      closedTabs: [],
    });
  });

  describe('openTab / switchTab / closeTab', () => {
    it('opens a tab and sets it as active by default', () => {
      const id = useRequestStore.getState().openTab(makeHttp());
      const state = useRequestStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.activeTabId).toBe(id);
    });

    it('opens a tab without switching when switchTo: false', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().openTab(makeGrpc(), { switchTo: false });
      expect(useRequestStore.getState().activeTabId).toBe(a);
    });

    it('switches active tab', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().switchTab(a);
      expect(useRequestStore.getState().activeTabId).toBe(a);
      useRequestStore.getState().switchTab(b);
      expect(useRequestStore.getState().activeTabId).toBe(b);
    });

    it('switchTab is a no-op for unknown id', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().switchTab('nope');
      expect(useRequestStore.getState().activeTabId).toBe(a);
    });

    it('closing the active tab activates the right neighbour, then left', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      const c = useRequestStore.getState().openTab(makeHttp());
      // Active is c (last opened). Close b — active stays c.
      useRequestStore.getState().closeTab(b);
      expect(useRequestStore.getState().activeTabId).toBe(c);
      // Close c — active falls back to a (left neighbour, since no right).
      useRequestStore.getState().closeTab(c);
      expect(useRequestStore.getState().activeTabId).toBe(a);
    });

    it('closing a non-active tab keeps active', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().switchTab(a);
      useRequestStore.getState().closeTab(b);
      expect(useRequestStore.getState().activeTabId).toBe(a);
    });

    it('closing the last tab leaves activeTabId null', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().closeTab(a);
      expect(useRequestStore.getState().tabs).toHaveLength(0);
      expect(useRequestStore.getState().activeTabId).toBeNull();
    });

    it('releases retained Monaco models when a tab closes', () => {
      const tabId = useRequestStore.getState().openTab(makeHttp());

      useRequestStore.getState().closeTab(tabId);

      expect(monacoLifecycleMocks.disposeRetainedMonacoModelsForOwner).toHaveBeenCalledWith(tabId);
    });
  });

  describe('updateRequest', () => {
    it('mutates the active tab and marks isDirty', () => {
      useRequestStore.getState().openTab(makeHttp({ url: 'https://a.com' }));
      useRequestStore.getState().updateRequest({ url: 'https://b.com' });
      const tab = useRequestStore.getState().getActiveTab()!;
      expect((tab.request as HttpRequest).url).toBe('https://b.com');
      expect(tab.isDirty).toBe(true);
    });

    it('refuses a value the request cannot hold, in plain words', () => {
      useRequestStore.getState().openTab(makeHttp({ url: 'https://a.com' }));
      vi.spyOn(console, 'error').mockImplementationOnce(() => {});
      vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
      const digest = { username: 'ada' } as unknown as NonNullable<HttpRequest['auth']['digest']>;
      const kept = useRequestStore.getState().updateRequest({ auth: { type: 'digest', digest } });
      expect(kept).toBe(false);
      const [title, options] = vi.mocked(toast.error).mock.lastCall ?? [];
      expect(title).toBe('Change not saved');
      expect(options?.description).toMatch(/left as it was\.$/);
      expect(JSON.stringify(options)).not.toMatch(/schema|invalid_type|\{\\"/);
    });

    it('does not mutate other tabs', () => {
      const a = useRequestStore.getState().openTab(makeHttp({ url: 'https://a.com' }));
      useRequestStore.getState().openTab(makeHttp({ url: 'https://b.com' }));
      // The newly opened tab is now active; mutate it
      useRequestStore.getState().updateRequest({ url: 'https://b-edited.com' });
      const tabA = useRequestStore.getState().tabs.find((t) => t.id === a)!;
      expect((tabA.request as HttpRequest).url).toBe('https://a.com');
    });

    it('is a no-op when no active tab', () => {
      useRequestStore.getState().updateRequest({ url: 'https://x.com' } as Partial<HttpRequest>);
      expect(useRequestStore.getState().tabs).toHaveLength(0);
    });

    it('rejects invalid updates and does not mutate the active tab', () => {
      // Toast is mocked via the test setup; we verify the store doesn't mutate.
      useRequestStore.getState().openTab(makeHttp({ url: 'https://a.com', method: 'GET' }));
      // The validator should reject a method value that isn't a valid RFC 9110 token
      useRequestStore.getState().updateRequest({ method: 'NOT A VERB' });
      const tab = useRequestStore.getState().getActiveTab()!;
      expect((tab.request as HttpRequest).url).toBe('https://a.com');
      expect((tab.request as HttpRequest).method).toBe('GET'); // unchanged
    });

    it('updates a specified extant tab without changing the active tab', () => {
      const originTabId = useRequestStore
        .getState()
        .openTab(makeHttp({ url: 'https://origin.example' }));
      const activeTabId = useRequestStore
        .getState()
        .openTab(makeHttp({ url: 'https://active.example' }));

      expect(
        useRequestStore
          .getState()
          .updateRequestForTab(originTabId, { url: 'https://origin-updated.example' })
      ).toBe(true);

      const state = useRequestStore.getState();
      expect(state.activeTabId).toBe(activeTabId);
      expect((state.tabs.find((tab) => tab.id === originTabId)?.request as HttpRequest).url).toBe(
        'https://origin-updated.example'
      );
      expect((state.tabs.find((tab) => tab.id === activeTabId)?.request as HttpRequest).url).toBe(
        'https://active.example'
      );
    });

    it("leaves a clean tab clean for the app's own writes, and never clears a user's edit", () => {
      const store = useRequestStore.getState();
      const id = store.openTab(makeHttp({ url: 'https://a.example' }));
      const isDirty = () => useRequestStore.getState().tabs.find((t) => t.id === id)?.isDirty;

      store.updateRequestForTab(id, { url: 'https://b.example' }, { keepClean: true });
      expect(isDirty()).toBe(false);
      store.updateRequestForTab(id, { url: 'https://c.example' });
      expect(isDirty()).toBe(true);
      store.updateRequestForTab(id, { url: 'https://d.example' }, { keepClean: true });
      expect(isDirty()).toBe(true);
    });

    it('does not update the active tab when a specified origin tab has closed', () => {
      const closedTabId = useRequestStore.getState().openTab(makeHttp());
      const activeTabId = useRequestStore
        .getState()
        .openTab(makeHttp({ url: 'https://active.example' }));
      useRequestStore.getState().closeTab(closedTabId);

      expect(
        useRequestStore
          .getState()
          .updateRequestForTab(closedTabId, { url: 'https://wrong.example' })
      ).toBe(false);

      const state = useRequestStore.getState();
      expect(state.activeTabId).toBe(activeTabId);
      expect((state.tabs[0]?.request as HttpRequest).url).toBe('https://active.example');
    });

    it('rejects an invalid update for a specified tab without mutating either tab', () => {
      const originTabId = useRequestStore
        .getState()
        .openTab(makeHttp({ url: 'https://origin.example', method: 'GET' }));
      const activeTabId = useRequestStore
        .getState()
        .openTab(makeHttp({ url: 'https://active.example' }));

      expect(
        useRequestStore.getState().updateRequestForTab(originTabId, { method: 'NOT A VERB' })
      ).toBe(false);

      const state = useRequestStore.getState();
      expect(state.activeTabId).toBe(activeTabId);
      expect(state.tabs.find((tab) => tab.id === originTabId)?.request).toMatchObject({
        url: 'https://origin.example',
        method: 'GET',
      });
      expect(state.tabs.find((tab) => tab.id === originTabId)?.isDirty).toBe(false);
      expect((state.tabs.find((tab) => tab.id === activeTabId)?.request as HttpRequest).url).toBe(
        'https://active.example'
      );
    });
  });

  describe('setCurrentResponse / setScriptResult', () => {
    it('sets response on the active tab only', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      const responseB = makeResponse('whatever');
      useRequestStore.getState().setCurrentResponse(responseB);
      const tabA = useRequestStore.getState().tabs.find((t) => t.id === a)!;
      const tabB = useRequestStore.getState().tabs.find((t) => t.id === b)!;
      expect(tabA.response).toBeUndefined();
      expect(tabB.response).toEqual(responseB);
    });

    it('clears the active tab response when set to null', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setCurrentResponse(makeResponse('x'));
      useRequestStore.getState().setCurrentResponse(null);
      expect(useRequestStore.getState().getActiveTab()!.response).toBeNull();
    });

    it('sets scriptResult on the active tab only', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().setScriptResult({
        preRequest: { success: true, logs: [], errors: [], variables: {} },
      });
      const tabA = useRequestStore.getState().tabs.find((t) => t.id === a)!;
      expect(tabA.scriptResult).toBeUndefined();
      expect(useRequestStore.getState().getActiveTab()!.scriptResult).toBeDefined();
    });

    it('sets response and script results on a specified tab without changing the active tab', () => {
      const originTabId = useRequestStore.getState().openTab(makeHttp());
      const activeTabId = useRequestStore.getState().openTab(makeGrpc());
      const response = makeResponse('origin-request');
      const scriptResult = {
        preRequest: { success: true, logs: [], errors: [], variables: { origin: 'true' } },
      };

      useRequestStore.getState().setCurrentResponseForTab(originTabId, response);
      useRequestStore.getState().setScriptResultForTab(originTabId, scriptResult);

      const state = useRequestStore.getState();
      const originTab = state.tabs.find((tab) => tab.id === originTabId);
      const activeTab = state.tabs.find((tab) => tab.id === activeTabId);
      expect(state.activeTabId).toBe(activeTabId);
      expect(originTab?.response).toEqual(response);
      expect(originTab?.scriptResult).toEqual(scriptResult);
      expect(activeTab?.response).toBeUndefined();
      expect(activeTab?.scriptResult).toBeUndefined();
    });

    it('does not write a response or script result when the specified tab has closed', () => {
      const closedTabId = useRequestStore.getState().openTab(makeHttp());
      const activeTabId = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().closeTab(closedTabId);

      useRequestStore.getState().setCurrentResponseForTab(closedTabId, makeResponse('closed'));
      useRequestStore.getState().setScriptResultForTab(closedTabId, {
        test: { success: true, logs: [], errors: [], variables: {} },
      });

      const state = useRequestStore.getState();
      expect(state.activeTabId).toBe(activeTabId);
      expect(state.tabs).toHaveLength(1);
      expect(state.tabs[0]?.response).toBeUndefined();
      expect(state.tabs[0]?.scriptResult).toBeUndefined();
    });
  });

  describe('duplicateTab', () => {
    it('creates a new tab with the same request data but a fresh request id', () => {
      const a = useRequestStore.getState().openTab(makeHttp({ id: 'orig', url: 'https://a.com' }));
      const dup = useRequestStore.getState().duplicateTab(a)!;
      expect(dup).not.toBe(a);
      const dupTab = useRequestStore.getState().tabs.find((t) => t.id === dup)!;
      expect((dupTab.request as HttpRequest).url).toBe('https://a.com');
      expect(dupTab.request.id).not.toBe('orig');
    });

    it('keeps the saved item as scope only, and carries the unsaved-changes mark', () => {
      const store = useRequestStore.getState();
      const saved = store.openTab(makeHttp({ id: 'orig' }), { savedRequestId: 'item-1' });
      const tabOf = (id: string | null) =>
        useRequestStore.getState().tabs.find((t) => t.id === id)!;
      const clean = tabOf(store.duplicateTab(saved));
      expect(clean).toMatchObject({ originItemId: 'item-1', isDirty: false });
      expect(clean.savedRequestId).toBeUndefined();

      store.updateRequestForTab(clean.id, { url: 'https://edited.test' });
      expect(tabOf(store.duplicateTab(clean.id))).toMatchObject({
        originItemId: 'item-1',
        isDirty: true,
      });
    });

    it('returns null when source tab does not exist', () => {
      expect(useRequestStore.getState().duplicateTab('nonexistent')).toBeNull();
    });

    it('suffixes a named duplicate with "(copy)" but keeps default names', () => {
      const named = useRequestStore.getState().openTab(makeHttp({ name: 'Get users' }));
      const dup = useRequestStore.getState().duplicateTab(named)!;
      const tabs = useRequestStore.getState().tabs;
      expect(tabs.find((t) => t.id === dup)?.request.name).toBe('Get users (copy)');
      const unnamed = useRequestStore.getState().openTab(makeHttp({ name: 'New Request' }));
      const dup2 = useRequestStore.getState().duplicateTab(unnamed)!;
      expect(useRequestStore.getState().tabs.find((t) => t.id === dup2)?.request.name).toBe(
        'New Request'
      );
    });
  });

  describe('closeTabsToRight / reopenClosedTab', () => {
    const names = () => useRequestStore.getState().tabs.map((t) => t.request.name);

    it('closes only the tabs right of the target and keeps the active tab when it survives', () => {
      const s = useRequestStore.getState();
      const a = s.openTab(makeHttp({ name: 'A' }));
      s.openTab(makeHttp({ name: 'B' }));
      s.openTab(makeHttp({ name: 'C' }));
      s.switchTab(a);
      useRequestStore.getState().closeTabsToRight(a);
      expect(names()).toEqual(['A']);
      expect(useRequestStore.getState().activeTabId).toBe(a);
    });

    it('activates the target when the active tab was closed, and no-ops at the end', () => {
      const s = useRequestStore.getState();
      const a = s.openTab(makeHttp({ name: 'A' }));
      s.openTab(makeHttp({ name: 'B' }));
      useRequestStore.getState().closeTabsToRight(a);
      expect(useRequestStore.getState().activeTabId).toBe(a);
      useRequestStore.getState().closeTabsToRight(a);
      useRequestStore.getState().closeTabsToRight('missing');
      expect(names()).toEqual(['A']);
    });

    it('reopens closed tabs newest-first with fresh ids and no stale response', () => {
      const s = useRequestStore.getState();
      const a = s.openTab(makeHttp({ name: 'A' }));
      const b = s.openTab(makeHttp({ name: 'B' }));
      useRequestStore.getState().setCurrentResponseForTab(b, makeResponse('x'));
      useRequestStore.getState().closeTab(b);
      useRequestStore.getState().closeTab(a);

      useRequestStore.getState().reopenClosedTab();
      expect(names()).toEqual(['A']);
      useRequestStore.getState().reopenClosedTab();
      expect(names()).toEqual(['A', 'B']);
      const reopened = useRequestStore.getState().tabs[1]!;
      expect(reopened.id).not.toBe(b);
      expect(reopened.response).toBeNull();
      expect(useRequestStore.getState().activeTabId).toBe(reopened.id);

      useRequestStore.getState().reopenClosedTab(); // empty stack: no-op
      expect(names()).toEqual(['A', 'B']);
    });

    it('remembers tabs closed by Close Others and Close All', () => {
      const s = useRequestStore.getState();
      const a = s.openTab(makeHttp({ name: 'A' }));
      s.openTab(makeHttp({ name: 'B' }));
      useRequestStore.getState().closeOtherTabs(a);
      useRequestStore.getState().closeAllTabs();
      expect(useRequestStore.getState().closedTabs.map((t) => t.request.name)).toEqual(['B', 'A']);
    });
  });

  describe('reorderTabs', () => {
    it('reorders to match the supplied id list', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      const c = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().reorderTabs([c, a, b]);
      const ids = useRequestStore.getState().tabs.map((t) => t.id);
      expect(ids).toEqual([c, a, b]);
    });

    it('rejects orderedIds with wrong length', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().openTab(makeGrpc());
      const before = useRequestStore.getState().tabs.map((t) => t.id);
      useRequestStore.getState().reorderTabs(['only-one']);
      const after = useRequestStore.getState().tabs.map((t) => t.id);
      expect(after).toEqual(before);
    });

    it('rejects orderedIds containing unknown ids', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      const before = useRequestStore.getState().tabs.map((t) => t.id);
      useRequestStore.getState().reorderTabs([a, 'unknown']);
      void b;
      const after = useRequestStore.getState().tabs.map((t) => t.id);
      expect(after).toEqual(before);
    });
  });

  describe('closeOtherTabs / closeAllTabs', () => {
    it('closeOtherTabs leaves only the named tab active', () => {
      useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().closeOtherTabs(b);
      expect(useRequestStore.getState().tabs).toHaveLength(1);
      expect(useRequestStore.getState().activeTabId).toBe(b);
    });

    it('closeOtherTabs is a no-op for unknown id', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().closeOtherTabs('unknown');
      expect(useRequestStore.getState().tabs).toHaveLength(2);
    });

    it('closeAllTabs clears everything', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().closeAllTabs();
      expect(useRequestStore.getState().tabs).toHaveLength(0);
      expect(useRequestStore.getState().activeTabId).toBeNull();
    });
  });

  describe('togglePinTab', () => {
    it('moves a pinned tab to the front and keeps it through bulk closes', () => {
      const store = useRequestStore.getState;
      const a = store().openTab(makeHttp());
      const b = store().openTab(makeGrpc());
      const c = store().openTab(makeHttp());
      store().togglePinTab(c);
      expect(store().tabs.map((t) => t.id)).toEqual([c, a, b]);

      store().closeOtherTabs(a);
      expect(store().tabs.map((t) => t.id)).toEqual([c, a]);
      expect(store().activeTabId).toBe(a);

      store().closeAllTabs();
      expect(store().tabs.map((t) => t.id)).toEqual([c]);
      expect(store().activeTabId).toBe(c);
    });

    it('reorderTabs cannot move an unpinned tab ahead of a pinned one', () => {
      const store = useRequestStore.getState;
      const a = store().openTab(makeHttp());
      const b = store().openTab(makeGrpc());
      store().togglePinTab(b);
      store().reorderTabs([a, b]);
      expect(store().tabs.map((t) => t.id)).toEqual([b, a]);
    });
  });

  describe('createNewRequest', () => {
    it('opens a new HTTP tab with default values', () => {
      const id = useRequestStore.getState().createNewRequest('http');
      const tab = useRequestStore.getState().tabs.find((t) => t.id === id)!;
      expect(tab.request.type).toBe('http');
      expect(tab.request.name).toBe('New Request');
    });

    it('opens a new gRPC tab', () => {
      const id = useRequestStore.getState().createNewRequest('grpc');
      const tab = useRequestStore.getState().tabs.find((t) => t.id === id)!;
      expect(tab.request.type).toBe('grpc');
    });

    it('opens a new SSE tab', () => {
      const id = useRequestStore.getState().createNewRequest('sse');
      const tab = useRequestStore.getState().tabs.find((t) => t.id === id)!;
      expect(tab.request.type).toBe('sse');
    });

    it('opens a new MCP tab', () => {
      const id = useRequestStore.getState().createNewRequest('mcp');
      const tab = useRequestStore.getState().tabs.find((t) => t.id === id)!;
      expect(tab.request.type).toBe('mcp');
    });
  });

  describe('isLoading', () => {
    it('toggles the global loading flag', () => {
      useRequestStore.getState().setLoading(true);
      expect(useRequestStore.getState().isLoading).toBe(true);
      useRequestStore.getState().setLoading(false);
      expect(useRequestStore.getState().isLoading).toBe(false);
    });
  });

  describe('per-tab loading', () => {
    it('tracks loading per tab and reflects only the active tab in isLoading', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().switchTab(a);
      useRequestStore.getState().setLoading(true, a);
      expect(useRequestStore.getState().isLoading).toBe(true);
      expect(useRequestStore.getState().loadingTabIds).toEqual([a]);

      useRequestStore.getState().switchTab(b);
      expect(useRequestStore.getState().isLoading).toBe(false);

      useRequestStore.getState().switchTab(a);
      expect(useRequestStore.getState().isLoading).toBe(true);

      // Completion on the originating tab clears only that tab.
      useRequestStore.getState().setLoading(true, b);
      useRequestStore.getState().setLoading(false, a);
      expect(useRequestStore.getState().isLoading).toBe(false);
      expect(useRequestStore.getState().loadingTabIds).toEqual([b]);
    });

    it('defaults to the active tab and clears the tab it was set on', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeHttp(), { switchTo: false });
      useRequestStore.getState().setLoading(true);
      expect(useRequestStore.getState().loadingTabIds).toEqual([a]);
      useRequestStore.getState().switchTab(b);
      // A legacy caller (no tabId) finishing after a tab switch still clears
      // the tab it started on, not the newly active one.
      useRequestStore.getState().setLoading(false);
      expect(useRequestStore.getState().loadingTabIds).toEqual([]);
      useRequestStore.getState().switchTab(a);
      expect(useRequestStore.getState().isLoading).toBe(false);
    });

    it('drops a closed tab from loading and recomputes isLoading for the next active tab', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setLoading(true, a);
      useRequestStore.getState().setLoading(true, b);
      useRequestStore.getState().closeTab(b);
      expect(useRequestStore.getState().activeTabId).toBe(a);
      expect(useRequestStore.getState().loadingTabIds).toEqual([a]);
      expect(useRequestStore.getState().isLoading).toBe(true);
      useRequestStore.getState().openTab(makeHttp());
      expect(useRequestStore.getState().isLoading).toBe(false);
    });
  });

  describe('setDirty', () => {
    it('marks the active tab dirty', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setDirty(true);
      expect(useRequestStore.getState().getActiveTab()!.isDirty).toBe(true);
    });

    it('clears the active tab dirty flag', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().updateRequest({ url: 'https://x' });
      expect(useRequestStore.getState().getActiveTab()!.isDirty).toBe(true);
      useRequestStore.getState().setDirty(false);
      expect(useRequestStore.getState().getActiveTab()!.isDirty).toBe(false);
    });
  });

  describe('tab naming and saved-request links', () => {
    it('renames an existing tab once and keeps unknown or unchanged tabs intact', () => {
      const tabId = useRequestStore.getState().openTab(makeHttp({ name: 'Original' }));
      useRequestStore.getState().renameTab(tabId, 'Renamed');
      expect(useRequestStore.getState().getActiveTab()).toMatchObject({
        isDirty: true,
        request: { name: 'Renamed' },
      });

      const renamed = useRequestStore.getState().getActiveTab();
      useRequestStore.getState().renameTab(tabId, 'Renamed');
      useRequestStore.getState().renameTab('missing', 'Ignored');
      expect(useRequestStore.getState().getActiveTab()).toBe(renamed);
    });

    it('links, detaches, and clears saved-request tab state without changing unrelated tabs', () => {
      const linkedId = useRequestStore.getState().openTab(makeHttp());
      const otherId = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().linkTabToSavedRequest(linkedId, 'saved-1');
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)).toMatchObject({
        savedRequestId: 'saved-1',
        isDirty: false,
      });

      const linked = useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)!;
      useRequestStore.getState().linkTabToSavedRequest(linkedId, 'saved-1');
      useRequestStore.getState().linkTabToSavedRequest('missing', 'saved-2');
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)).toBe(linked);

      useRequestStore.getState().detachTabsFromSavedRequests(new Set(['saved-1']));
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)).toMatchObject({
        isDirty: true,
      });
      expect(
        useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)?.savedRequestId
      ).toBeUndefined();
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === otherId)?.request.type).toBe(
        'grpc'
      );

      const detached = useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)!;
      useRequestStore.getState().detachTabsFromSavedRequests(new Set(['saved-1']));
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)).toBe(detached);

      useRequestStore.getState().clearTabDirty(linkedId);
      expect(useRequestStore.getState().tabs.find((tab) => tab.id === linkedId)?.isDirty).toBe(
        false
      );
      useRequestStore.getState().clearTabDirty(linkedId);
      useRequestStore.getState().clearTabDirty('missing');
    });
  });

  describe('setStreamingEvents / clearStreamingEvents', () => {
    async function* emptyEvents(): AsyncIterable<{ type: 'sse'; payload: { data: string } }> {
      yield { type: 'sse', payload: { data: 'a' } };
    }

    it('attaches the iterable to the active tab and clears the buffered response', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setCurrentResponse(makeResponse('whatever'));
      const events = emptyEvents();
      useRequestStore.getState().setStreamingEvents(events);
      const tab = useRequestStore.getState().getActiveTab()!;
      expect(tab.streamingEvents).toBe(events);
      // Buffered response is cleared so ResponseViewer dispatches unambiguously
      expect(tab.response).toBeNull();
    });

    it('only sets streamingEvents on the active tab', () => {
      const a = useRequestStore.getState().openTab(makeHttp());
      const b = useRequestStore.getState().openTab(makeGrpc());
      const events = emptyEvents();
      useRequestStore.getState().setStreamingEvents(events);
      const tabA = useRequestStore.getState().tabs.find((t) => t.id === a)!;
      const tabB = useRequestStore.getState().tabs.find((t) => t.id === b)!;
      expect(tabA.streamingEvents).toBeUndefined();
      expect(tabB.streamingEvents).toBe(events);
    });

    it('clearStreamingEvents removes the field from the active tab', () => {
      useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setStreamingEvents(emptyEvents());
      expect(useRequestStore.getState().getActiveTab()!.streamingEvents).toBeDefined();
      useRequestStore.getState().clearStreamingEvents();
      expect(useRequestStore.getState().getActiveTab()!.streamingEvents).toBeUndefined();
    });

    it('clearStreamingEvents is a no-op when no streaming is in flight', () => {
      useRequestStore.getState().openTab(makeHttp());
      const before = useRequestStore.getState().getActiveTab()!;
      useRequestStore.getState().clearStreamingEvents();
      const after = useRequestStore.getState().getActiveTab()!;
      // No structural change — the same tab object reference is preserved
      expect(after).toBe(before);
    });

    it('replacing streamingEvents on a subsequent call drops the prior iterable', () => {
      useRequestStore.getState().openTab(makeHttp());
      const first = emptyEvents();
      useRequestStore.getState().setStreamingEvents(first);
      const second = emptyEvents();
      useRequestStore.getState().setStreamingEvents(second);
      expect(useRequestStore.getState().getActiveTab()!.streamingEvents).toBe(second);
      expect(useRequestStore.getState().getActiveTab()!.streamingEvents).not.toBe(first);
    });

    it('sets and clears streaming events on a specified inactive tab', () => {
      const originTabId = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().setCurrentResponseForTab(originTabId, makeResponse('origin'));
      const activeTabId = useRequestStore.getState().openTab(makeGrpc());
      const events = emptyEvents();

      useRequestStore.getState().setStreamingEventsForTab(originTabId, events);

      let state = useRequestStore.getState();
      expect(state.activeTabId).toBe(activeTabId);
      expect(state.tabs.find((tab) => tab.id === originTabId)).toMatchObject({
        streamingEvents: events,
        response: null,
      });
      expect(state.tabs.find((tab) => tab.id === activeTabId)?.streamingEvents).toBeUndefined();

      useRequestStore.getState().clearStreamingEventsForTab(originTabId);

      state = useRequestStore.getState();
      expect(state.tabs.find((tab) => tab.id === originTabId)?.streamingEvents).toBeUndefined();
      expect(state.activeTabId).toBe(activeTabId);
    });

    it('preserves tab identity when targeted streaming cleanup has nothing to clear', () => {
      const tabId = useRequestStore.getState().openTab(makeHttp());
      const before = useRequestStore.getState().tabs.find((tab) => tab.id === tabId);

      useRequestStore.getState().clearStreamingEventsForTab(tabId);

      expect(useRequestStore.getState().tabs.find((tab) => tab.id === tabId)).toBe(before);
    });

    it('does not attach targeted streaming events after the origin tab closes', () => {
      const closedTabId = useRequestStore.getState().openTab(makeHttp());
      const activeTabId = useRequestStore.getState().openTab(makeGrpc());
      useRequestStore.getState().closeTab(closedTabId);

      useRequestStore.getState().setStreamingEventsForTab(closedTabId, emptyEvents());
      useRequestStore.getState().clearStreamingEventsForTab(closedTabId);

      const state = useRequestStore.getState();
      expect(state.tabs).toHaveLength(1);
      expect(state.activeTabId).toBe(activeTabId);
      expect(state.tabs[0]?.streamingEvents).toBeUndefined();
    });

    it('streamingEvents is JSON-serializable safe via partialize-style stripping', () => {
      // Simulates the persist middleware's partialize stripping streamingEvents.
      // We verify that after stripping, the tabs array can be JSON-serialized
      // without losing any other state.
      useRequestStore.getState().openTab(makeHttp({ url: 'https://example.com' }));
      useRequestStore.getState().setStreamingEvents(emptyEvents());
      const stripped = useRequestStore
        .getState()
        .tabs.map(({ streamingEvents: _drop, ...rest }) => rest);
      const json = JSON.stringify(stripped);
      const parsed = JSON.parse(json) as Array<{ streamingEvents?: unknown; request: HttpRequest }>;
      expect(parsed[0]!.streamingEvents).toBeUndefined();
      expect(parsed[0]!.request.url).toBe('https://example.com');
    });
  });

  describe('persist.partialize', () => {
    it('strips tab.response from persisted state (kept in memory only)', () => {
      // Response bodies can be tens of MB; they already live in useHistoryStore.
      // Persisting them per tab makes every tab switch + write a hot-path cost.
      const opts = useRequestStore.persist.getOptions();
      const partialize = opts.partialize as (s: unknown) => unknown;
      const sample = {
        activeTabId: 't1',
        tabs: [
          {
            id: 't1',
            request: makeHttp({ id: 'r1', url: 'https://x' }),
            response: {
              id: 'res-1',
              requestId: 'r1',
              status: 200,
              statusText: 'OK',
              body: 'x'.repeat(5_000_000),
              size: 5_000_000,
              headers: {},
              time: 0,
              timestamp: Date.now(),
            },
            streamingEvents: undefined,
          },
        ],
      };
      const persisted = partialize(sample) as { tabs: Array<{ response: unknown }> };
      // Either response is omitted entirely OR set to null.
      expect(persisted.tabs[0]!.response == null).toBe(true);
    });

    it('saves script results without the variable values, which are often tokens', () => {
      const { partialize } = useRequestStore.persist.getOptions();
      const phase = {
        success: true,
        logs: [],
        errors: [],
        tests: [{ name: 't', passed: true }],
        variables: { token: 'tok-secret' },
        environmentMutations: { token: 'tok-secret' },
        collectionMutations: { token: 'tok-secret' },
        globalsMutations: { token: 'tok-secret' },
        runtimeWrites: { token: 'tok-secret' },
        requestHeaders: { Authorization: 'Bearer tok-secret' },
        requestMetadata: { authorization: 'Bearer tok-secret' },
        visualization: { template: '', data: 'tok-secret' },
      };
      const state = useRequestStore.getState();
      const saved = JSON.stringify(
        partialize?.({
          ...state,
          activeTabId: 't1',
          tabs: [
            {
              id: 't1',
              isDirty: false,
              request: makeHttp({ id: 'r1', url: 'https://x' }),
              scriptResult: { preRequest: phase, test: phase },
            },
          ],
        } as typeof state)
      );
      expect(saved).toContain('"passed":true');
      expect(saved).not.toContain('tok-secret');
    });

    it('preserves request and other tab fields in persisted state', () => {
      const opts = useRequestStore.persist.getOptions();
      const partialize = opts.partialize as (s: unknown) => unknown;
      const sample = {
        activeTabId: 't1',
        tabs: [
          {
            id: 't1',
            savedRequestId: 'saved-1',
            isDirty: true,
            request: makeHttp({ id: 'r1', url: 'https://example.com' }),
            response: { id: 'res', body: 'big' },
            streamingEvents: undefined,
          },
        ],
      };
      const persisted = partialize(sample) as {
        activeTabId: string;
        tabs: Array<{
          id: string;
          savedRequestId?: string;
          isDirty?: boolean;
          request: HttpRequest;
        }>;
      };
      expect(persisted.activeTabId).toBe('t1');
      expect(persisted.tabs[0]!.id).toBe('t1');
      expect(persisted.tabs[0]!.savedRequestId).toBe('saved-1');
      expect(persisted.tabs[0]!.isDirty).toBe(true);
      expect(persisted.tabs[0]!.request.url).toBe('https://example.com');
    });
  });

  describe('persist migration and rehydration', () => {
    it('migrates the legacy active request without retaining a stale response', async () => {
      const migrate = useRequestStore.persist.getOptions().migrate!;
      const response = makeResponse('current');
      const migrated = (await migrate(
        {
          currentRequest: makeHttp({ id: 'current' }),
          httpRequest: makeHttp({ id: 'http' }),
          grpcRequest: makeGrpc({ id: 'grpc' }),
          currentResponse: response,
        },
        2
      )) as { tabs: Array<{ request: HttpRequest | GrpcRequest; response: unknown }> };

      expect(migrated.tabs.map((tab) => tab.request.id)).toEqual(['current']);
      expect(migrated.tabs[0]?.response).toEqual(response);
    });

    it('migrates pre-SecretRef auth while preserving tabs without auth fields', async () => {
      const migrate = useRequestStore.persist.getOptions().migrate!;
      const migrated = (await migrate(
        {
          tabs: [
            {
              id: 'plain',
              request: makeHttp({ auth: { type: 'bearer', bearer: { token: 'secret' } } }),
            },
            { id: 'without-auth', request: { id: 'opaque' } },
          ],
        },
        3
      )) as { tabs: Array<{ id: string; request: { auth?: unknown } | undefined }> };

      expect(migrated.tabs[0]?.request?.auth).toMatchObject({
        type: 'bearer',
        bearer: { token: { kind: 'inline', value: 'secret' } },
      });
      expect(migrated.tabs[1]?.request).toEqual({ id: 'opaque' });
    });

    it('repairs an invalid active tab and reseeds an empty rehydrated store via merge', () => {
      const merge = useRequestStore.persist.getOptions().merge as (
        persisted: unknown,
        current: unknown
      ) => { activeTabId: string | null; tabs: Array<{ id: string }> };
      const current = useRequestStore.getState();
      const first = {
        id: 'first',
        request: makeHttp({ id: 'first-request' }),
        isDirty: false,
      };
      const invalidActive = { activeTabId: 'missing', tabs: [first] };
      const repaired = merge(invalidActive, current);
      expect(repaired.activeTabId).toBe('first');
      // Input is not mutated in place.
      expect(invalidActive.activeTabId).toBe('missing');

      const empty = { activeTabId: 'missing', tabs: [] as typeof invalidActive.tabs };
      const reseeded = merge(empty, current);
      expect(reseeded.tabs).toHaveLength(1);
      expect(reseeded.activeTabId).toBe(reseeded.tabs[0]?.id);
      expect(empty.tabs).toHaveLength(0);
    });

    it('detaches closed tabs from deleted saved requests so reopening does not relink', () => {
      const id = useRequestStore.getState().openTab(makeHttp());
      useRequestStore.getState().linkTabToSavedRequest(id, 'saved-9');
      useRequestStore.getState().closeTab(id);
      expect(
        useRequestStore.getState().closedTabs.some((t) => t.savedRequestId === 'saved-9')
      ).toBe(true);
      useRequestStore.getState().detachTabsFromSavedRequests(new Set(['saved-9']));
      expect(
        useRequestStore.getState().closedTabs.some((t) => t.savedRequestId === 'saved-9')
      ).toBe(false);
      useRequestStore.getState().reopenClosedTab();
      const reopened = useRequestStore.getState().getActiveTab();
      expect(reopened?.savedRequestId).toBeUndefined();
    });
  });

  describe('openTabWithMode (pseudo-mode tabs)', () => {
    it('creates an HTTP placeholder tab tagged with the chosen mode', () => {
      const id = useRequestStore.getState().openTabWithMode('websocket');
      const state = useRequestStore.getState();
      const tab = state.tabs.find((t) => t.id === id);
      expect(tab).toBeDefined();
      expect(tab!.modeOverride).toBe('websocket');
      expect(tab!.request.type).toBe('http');
      expect(state.activeTabId).toBe(id);
    });

    it('marks a new GraphQL tab as a POST GraphQL request before it can be saved', () => {
      const id = useRequestStore.getState().openTabWithMode('graphql');
      const tab = useRequestStore.getState().tabs.find((candidate) => candidate.id === id);
      expect(tab?.modeOverride).toBe('graphql');
      expect(tab?.request).toMatchObject({
        type: 'http',
        method: 'POST',
        name: 'New GraphQL Request',
        body: { type: 'graphql', raw: '' },
      });
    });

    it('produces independent tabs for repeated invocations', () => {
      const a = useRequestStore.getState().openTabWithMode('socketio');
      const b = useRequestStore.getState().openTabWithMode('socketio');
      expect(a).not.toBe(b);
      expect(useRequestStore.getState().tabs).toHaveLength(2);
    });

    it('supports each pseudo-mode', () => {
      const modes = ['websocket', 'socketio', 'kafka', 'graphql'] as const;
      const ids = modes.map((m) => useRequestStore.getState().openTabWithMode(m));
      const tabs = useRequestStore.getState().tabs;
      for (let i = 0; i < modes.length; i++) {
        const tab = tabs.find((t) => t.id === ids[i]);
        expect(tab?.modeOverride).toBe(modes[i]);
      }
    });

    it('duplicateTab preserves modeOverride', () => {
      const id = useRequestStore.getState().openTabWithMode('kafka');
      const dupId = useRequestStore.getState().duplicateTab(id);
      expect(dupId).not.toBe(id);
      const dup = useRequestStore.getState().tabs.find((t) => t.id === dupId);
      expect(dup?.modeOverride).toBe('kafka');
    });

    it('closeTab on a pseudo-mode tab leaves the store consistent', () => {
      const a = useRequestStore.getState().openTabWithMode('websocket');
      const b = useRequestStore.getState().openTabWithMode('graphql');
      useRequestStore.getState().closeTab(a);
      const state = useRequestStore.getState();
      expect(state.tabs.map((t) => t.id)).toEqual([b]);
      expect(state.activeTabId).toBe(b);
    });
  });
});
