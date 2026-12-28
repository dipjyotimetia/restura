import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { MODE_DESCRIPTORS } from '@/features/registry/modes';
import { protocolRegistry } from '@/features/registry/registry';
import { cleanupConnectionLifecycle } from '@/lib/shared/connection-lifecycle';
import { debouncedStorage } from '@/lib/shared/debouncedStorage';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { redactMcpRequestForWebPersistence } from '@/lib/shared/mcpWebPersistence';
import { disposeRetainedMonacoModelsForOwner } from '@/lib/shared/monacoModelLifecycle';
import { createPersistedStore } from '@/lib/shared/persistence/createPersistedStore';
import { createRewriteAfterHydrate } from '@/lib/shared/persistence/rewriteAfterHydrate';
import { isPersistedRecord, passthroughStep } from '@/lib/shared/persistence/steps';
import type { MigrationStep } from '@/lib/shared/persistence/types';
import { migrateAuthConfigToSecretRef } from '@/lib/shared/secretRef-migrations';
import { validateRequestUpdate } from '@/lib/shared/store-validators';
import type {
  GrpcRequest,
  HttpRequest,
  McpRequest,
  Request,
  RequestTab,
  RequestType,
  Response,
  ScriptResult,
  SseRequest,
  StreamEventLike,
  TabModeOverride,
} from '@/types';
import { requestClientCertForPlatform } from './lib/clientCertPersistence';
import { copyTabConnection, rememberClosed, restoreClosedConnection } from './lib/tabConnections';
import {
  type BulkCloseSplit,
  nextActiveAfter,
  pinnedFirst,
  splitCloseAll,
  splitCloseOthers,
  splitCloseToRight,
  togglePinned,
} from './lib/tabPinning';
import {
  createTabFromRequest,
  findTabIndex,
  type LegacyRequestState,
  markSaved,
  migrateLegacyStateToTabs,
  tabScopeItemId,
} from './lib/tabs';
import { persistableScriptResult } from './persistableScriptResult';

interface ScriptResults {
  preRequest?: ScriptResult;
  test?: ScriptResult;
}

interface RequestState {
  tabs: RequestTab[];
  activeTabId: string | null;
  /**
   * Whether the ACTIVE tab has a send in flight. Derived from `loadingTabIds`
   * and recomputed on every tab switch / open / close, so a request running in
   * another tab never shows as loading here.
   */
  isLoading: boolean;
  /** Tabs with a send in flight (in-memory only). */
  loadingTabIds: string[];

  // Tab lifecycle
  openTab: (request: Request, options?: { savedRequestId?: string; switchTo?: boolean }) => string;
  closeTab: (id: string) => void;
  switchTab: (id: string) => void;
  duplicateTab: (id: string) => string | null;
  reorderTabs: (orderedIds: string[]) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  closeTabsToRight: (id: string) => void;
  /** Pin or unpin a tab; pinned tabs sit first and survive bulk closes. */
  togglePinTab: (id: string) => void;
  /**
   * Recently closed tabs, newest last. In-memory only (not persisted) and
   * capped, so a reload starts fresh. Feeds `reopenClosedTab`.
   */
  closedTabs: RequestTab[];
  reopenClosedTab: () => void;

  // Per-active-tab actions (names preserved for consumer compatibility)
  // Returns true when the update was validated and applied, false when it was
  // rejected (no active tab, or the merged request failed validation).
  updateRequest: (updates: Partial<Request>) => boolean;
  /** `keepClean`: the app filled this in, so it doesn't count as an unsaved edit. */
  updateRequestForTab: (
    tabId: string,
    updates: Partial<Request>,
    options?: { keepClean?: boolean }
  ) => boolean;
  setCurrentResponse: (response: Response | null) => void;
  setCurrentResponseForTab: (tabId: string, response: Response | null) => void;
  setScriptResult: (result: ScriptResults | null) => void;
  setScriptResultForTab: (tabId: string, result: ScriptResults | null) => void;
  /**
   * Mark a tab's send as started/finished. `tabId` defaults to the active tab;
   * a call without one that clears loading clears the tab the matching
   * untagged `setLoading(true)` started on, so a tab switch mid-request can't
   * strand it. Pass the originating tab id on completion when you have it.
   */
  setLoading: (loading: boolean, tabId?: string) => void;
  setDirty: (dirty: boolean) => void;
  /**
   * Attach an in-flight streaming response to the active tab. Replaces any
   * prior streaming events on that tab and clears the buffered response so
   * `ResponseViewer` dispatches to `StreamingResponseViewer`.
   */
  setStreamingEvents: (events: AsyncIterable<StreamEventLike>) => void;
  setStreamingEventsForTab: (tabId: string, events: AsyncIterable<StreamEventLike>) => void;
  /** Drop the streaming events from the active tab (no-op if none). */
  clearStreamingEvents: () => void;
  /** Drop streaming events from a specified extant tab (no-op if none). */
  clearStreamingEventsForTab: (tabId: string) => void;

  // Convenience
  createNewRequest: (type: RequestType) => string;
  /**
   * Opens a new placeholder HTTP tab tagged with a pseudo-mode (WS / Socket.IO
   * / Kafka / GraphQL). The actual connection state lives in the per-protocol
   * store; the tab is just the workspace shell.
   */
  openTabWithMode: (mode: TabModeOverride) => string;
  renameTab: (tabId: string, name: string) => void;
  linkTabToSavedRequest: (tabId: string, savedRequestId: string) => void;
  detachTabsFromSavedRequests: (savedRequestIds: ReadonlySet<string>) => void;
  clearTabDirty: (tabId: string) => void;

  // Selectors
  getActiveTab: () => RequestTab | null;
}

// Every default name assigned to a freshly created request — the four
// createDefault* factories below plus the feature protocol registries
// (src/features/*/protocol.ts, e.g. GraphQL). TabBar checks membership to
// decide when a tab still carries an auto-assigned name and can fall back to
// displaying the request's host+path. Keep in sync when adding a protocol.
export const DEFAULT_REQUEST_NAMES: ReadonlySet<string> = new Set([
  'New Request',
  'New GraphQL Request',
  'New gRPC Request',
  'New SSE Request',
  'New MCP Request',
]);

// The URL each createDefault* factory (or protocol registry) pre-fills for a
// given default name — used by TabBar to tell a still-pristine tab (URL
// untouched) from one the user has actually pointed somewhere, since several
// request types pre-fill a non-empty echo URL rather than starting blank.
export const DEFAULT_REQUEST_URLS: ReadonlyMap<string, string> = new Map([
  ['New Request', ECHO_URLS.http],
  ['New GraphQL Request', ECHO_URLS.graphql],
  ['New gRPC Request', ECHO_URLS.grpc],
  ['New SSE Request', ECHO_URLS.sse],
  ['New MCP Request', ECHO_URLS.mcp],
]);

const createDefaultHttpRequest = (): HttpRequest => ({
  id: uuidv4(),
  name: 'New Request',
  type: 'http',
  method: 'GET',
  url: ECHO_URLS.http,
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
});

const createDefaultGrpcRequest = (): GrpcRequest => ({
  id: uuidv4(),
  name: 'New gRPC Request',
  type: 'grpc',
  methodType: 'unary',
  url: ECHO_URLS.grpc,
  service: '',
  method: '',
  metadata: [],
  message: '',
  auth: { type: 'none' },
});

const createDefaultSseRequest = (): SseRequest => ({
  id: uuidv4(),
  name: 'New SSE Request',
  type: 'sse',
  // The SSE builder reads its URL from the tab, so seed the same echo
  // placeholder the old connection-scoped store used.
  url: ECHO_URLS.sse,
  headers: [],
  params: [],
  auth: { type: 'none' },
  reconnectOnResume: true,
});

const createDefaultMcpRequest = (): McpRequest => ({
  id: uuidv4(),
  name: 'New MCP Request',
  type: 'mcp',
  url: ECHO_URLS.mcp,
  transport: 'streamable-http',
  headers: [],
  auth: { type: 'none' },
});

const DEFAULT_REQUEST_FACTORIES: Record<RequestType, () => Request> = {
  http: createDefaultHttpRequest,
  grpc: createDefaultGrpcRequest,
  sse: createDefaultSseRequest,
  mcp: createDefaultMcpRequest,
};

/** A fresh default request of `type` (also the typed fixture factory for tests). */
export function defaultRequestForType(type: RequestType): Request {
  return DEFAULT_REQUEST_FACTORIES[type]();
}

function patchActiveTab(
  state: { tabs: RequestTab[]; activeTabId: string | null },
  patch: (tab: RequestTab) => RequestTab
): RequestTab[] {
  if (!state.activeTabId) return state.tabs;
  return patchTab(state.tabs, state.activeTabId, patch);
}

function patchTab(
  tabs: RequestTab[],
  tabId: string,
  patch: (tab: RequestTab) => RequestTab
): RequestTab[] {
  if (!tabs.some((tab) => tab.id === tabId)) return tabs;
  return tabs.map((tab) => (tab.id === tabId ? patch(tab) : tab));
}

/** `isLoading` for a given active tab, derived from the per-tab set. */
function loadingFor(loadingTabIds: readonly string[], activeTabId: string | null): boolean {
  return activeTabId !== null && loadingTabIds.includes(activeTabId);
}

/**
 * State patch for a change of tabs/active tab: drops loading entries for tabs
 * that no longer exist and recomputes the active tab's `isLoading`.
 */
function activeLoadingPatch(
  loadingTabIds: readonly string[],
  tabs: readonly RequestTab[],
  activeTabId: string | null
): { loadingTabIds: string[]; isLoading: boolean } {
  const live = loadingTabIds.filter((id) => tabs.some((t) => t.id === id));
  return { loadingTabIds: live, isLoading: loadingFor(live, activeTabId) };
}

/**
 * Dispatches per-tab connection cleanup through the lifecycle each protocol
 * declares in its registration (`registry/bootstrap`, imported by the app
 * entry). This store depends on neither the other stores nor their managers.
 */
function dispatchTabCleanup(closedTabIds: string[]): void {
  if (closedTabIds.length === 0) return;
  for (const id of closedTabIds) {
    disposeRetainedMonacoModelsForOwner(id);
    for (const { connectionLifecycle } of protocolRegistry.list()) {
      if (connectionLifecycle) cleanupConnectionLifecycle(id, connectionLifecycle);
    }
  }
}

/** Persisted schema version: one step per bump below; the newer-row guard reads it too. */
const REQUEST_STORE_VERSION = 5;

/**
 * One step per version bump over the persisted slice (see `partialize`), not
 * the whole store. Each step is total; `merge` repairs what is left (no tabs,
 * a dangling activeTabId). __tests__/storeUpgrades.test.ts hydrates a fixture
 * of every released version.
 */
export const requestMigrationSteps: MigrationStep[] = [
  // v0/v1 rows lived in localStorage; the Dexie move kept the shape.
  passthroughStep(1, 'dexie-storage'),
  // v3: per-protocol slots → tabs[] + activeTabId. Only the current request
  // (and its response) carried over.
  {
    name: 'legacy-slots-to-tabs',
    fromVersion: 2,
    apply: (state) => {
      if (!isPersistedRecord(state)) return { state };
      const legacy = state as Partial<LegacyRequestState>;
      return {
        state: migrateLegacyStateToTabs({
          currentRequest: legacy.currentRequest ?? null,
          httpRequest: legacy.httpRequest ?? null,
          grpcRequest: legacy.grpcRequest ?? null,
          sseRequest: legacy.sseRequest ?? null,
          mcpRequest: legacy.mcpRequest ?? null,
          currentResponse: legacy.currentResponse ?? null,
        }),
      };
    },
  },
  // v4: AuthConfig sensitive fields widened to SecretValue (ADR-0007).
  {
    name: 'auth-secret-values',
    fromVersion: 3,
    apply: (state) => {
      if (!isPersistedRecord(state) || !Array.isArray(state.tabs)) return { state };
      return {
        state: {
          ...state,
          tabs: state.tabs.map((tab: unknown) => {
            const request = (tab as { request?: { auth?: unknown } } | null)?.request;
            if (!request || typeof request !== 'object' || !('auth' in request)) return tab;
            const auth = migrateAuthConfigToSecretRef(request.auth);
            if (!auth) return tab;
            return { ...(tab as object), request: { ...request, auth } };
          }),
        },
      };
    },
  },
  // v5: per-request client-cert key material dropped on web. The scrub is in
  // `merge`; the bump makes zustand rewrite rows stored before it.
  passthroughStep(4, 'web-client-cert-rewrite'),
];

/**
 * `merge` only scrubs memory: a same-version row (e.g. a restored backup) would
 * keep client-cert plaintext on disk until the next write.
 */
const rewriteAfterHydrate = createRewriteAfterHydrate();

export const useRequestStore = create<RequestState>()(
  persist(
    (set, get) => {
      // Seed initial state with one blank HTTP tab so the page never renders empty.
      const initialTab = createTabFromRequest(createDefaultHttpRequest());
      // The tab an untagged `setLoading(true)` started on (legacy callers).
      let untaggedLoadingTabId: string | null = null;
      /** Commit a bulk close (others / all / to the right); pinned tabs are already in `kept`. */
      const applyBulkClose = (
        state: RequestState,
        { kept, removed }: BulkCloseSplit,
        fallbackActive?: string
      ): void => {
        if (removed.length === 0) return;
        const activeTabId = nextActiveAfter(kept, state.activeTabId, fallbackActive);
        set({
          tabs: kept,
          activeTabId,
          ...activeLoadingPatch(state.loadingTabIds, kept, activeTabId),
          closedTabs: rememberClosed(state.closedTabs, removed),
        });
        dispatchTabCleanup(removed.map((t) => t.id));
      };
      return {
        tabs: [initialTab],
        activeTabId: initialTab.id,
        isLoading: false,
        loadingTabIds: [],
        closedTabs: [],

        openTab: (request, options = {}) => {
          const tab = createTabFromRequest(
            request,
            options.savedRequestId !== undefined ? { savedRequestId: options.savedRequestId } : {}
          );
          const switchTo = options.switchTo ?? true;
          set((state) => {
            const activeTabId = switchTo ? tab.id : state.activeTabId;
            return {
              tabs: [...state.tabs, tab],
              activeTabId,
              isLoading: loadingFor(state.loadingTabIds, activeTabId),
            };
          });
          return tab.id;
        },

        closeTab: (id) => {
          const state = get();
          const idx = findTabIndex(state.tabs, id);
          if (idx === -1) return;
          const newTabs = state.tabs.filter((t) => t.id !== id);
          let nextActive: string | null = state.activeTabId;
          if (state.activeTabId === id) {
            // Pick neighbour to the right (same idx after filter), fallback to left
            const fallback = newTabs[idx] ?? newTabs[idx - 1] ?? null;
            nextActive = fallback ? fallback.id : null;
          }
          set({
            tabs: newTabs,
            activeTabId: nextActive,
            ...activeLoadingPatch(state.loadingTabIds, newTabs, nextActive),
            closedTabs: rememberClosed(state.closedTabs, [state.tabs[idx] as RequestTab]),
          });
          dispatchTabCleanup([id]);
        },

        switchTab: (id) => {
          const state = get();
          if (findTabIndex(state.tabs, id) === -1) return;
          set({ activeTabId: id, isLoading: loadingFor(state.loadingTabIds, id) });
        },

        duplicateTab: (id) => {
          const state = get();
          const source = state.tabs.find((t) => t.id === id);
          if (!source) return null;
          const copy = JSON.parse(JSON.stringify(source.request)) as Request;
          // Distinguish a named duplicate; default-named tabs already fall back
          // to showing their URL, so leave those alone.
          const name = DEFAULT_REQUEST_NAMES.has(copy.name) ? copy.name : `${copy.name} (copy)`;
          const clonedRequest: Request = { ...copy, id: uuidv4(), name };
          const originItemId = tabScopeItemId(source);
          const tab: RequestTab = {
            ...createTabFromRequest(clonedRequest, {
              ...(originItemId !== undefined && { originItemId }),
              ...(source.modeOverride !== undefined && { modeOverride: source.modeOverride }),
            }),
            isDirty: source.isDirty,
          };
          copyTabConnection(source, tab);
          set((s) => ({
            tabs: [...s.tabs, tab],
            activeTabId: tab.id,
            isLoading: false,
          }));
          return tab.id;
        },

        reorderTabs: (orderedIds) => {
          const state = get();
          if (orderedIds.length !== state.tabs.length) return;
          const byId = new Map(state.tabs.map((t) => [t.id, t]));
          const reordered = orderedIds
            .map((id) => byId.get(id))
            .filter((t): t is RequestTab => Boolean(t));
          if (reordered.length !== state.tabs.length) return;
          // A drag can't move an unpinned tab ahead of a pinned one.
          set({ tabs: pinnedFirst(reordered) });
        },

        togglePinTab: (id) => {
          const tabs = togglePinned(get().tabs, id);
          if (tabs) set({ tabs });
        },

        closeOtherTabs: (id) => {
          const state = get();
          if (findTabIndex(state.tabs, id) === -1) return;
          // "Close others" always lands on the tab it was invoked on.
          applyBulkClose({ ...state, activeTabId: id }, splitCloseOthers(state.tabs, id));
        },

        closeAllTabs: () => {
          const state = get();
          applyBulkClose(state, splitCloseAll(state.tabs));
        },

        closeTabsToRight: (id) => {
          const state = get();
          const idx = findTabIndex(state.tabs, id);
          if (idx === -1) return;
          applyBulkClose(state, splitCloseToRight(state.tabs, idx), id);
        },

        reopenClosedTab: () => {
          const state = get();
          const last = state.closedTabs[state.closedTabs.length - 1];
          if (!last) return;
          // Fresh tab id: cleanup listeners already tore down the old one.
          const tab: RequestTab = { ...last, id: uuidv4() };
          restoreClosedConnection(last.id, tab);
          set({
            tabs: pinnedFirst([...state.tabs, tab]),
            activeTabId: tab.id,
            isLoading: false,
            closedTabs: state.closedTabs.slice(0, -1),
          });
        },

        updateRequest: (updates) => {
          const { activeTabId, updateRequestForTab } = get();
          return activeTabId ? updateRequestForTab(activeTabId, updates) : false;
        },

        updateRequestForTab: (tabId, updates, options) => {
          const tab = get().tabs.find((candidate) => candidate.id === tabId);
          if (!tab) return false;
          let next: Request;
          try {
            next = validateRequestUpdate(tab.request, updates);
          } catch (error) {
            const msg = error instanceof Error ? error.message : 'Invalid request update';
            console.warn('Request update rejected:', msg, Object.keys(updates));
            toast.error('Change not saved', {
              description: 'This request can’t hold that value, so it was left as it was.',
            });
            return false;
          }
          set((s) => ({
            tabs: patchTab(s.tabs, tabId, (target) => ({
              ...target,
              request: next,
              isDirty: options?.keepClean ? target.isDirty : true,
            })),
          }));
          return true;
        },

        setCurrentResponse: (response) => {
          set((s) => ({
            tabs: patchActiveTab(s, (t) => ({ ...t, response })),
          }));
        },

        setCurrentResponseForTab: (tabId, response) => {
          set((s) => ({
            tabs: patchTab(s.tabs, tabId, (tab) => ({ ...tab, response })),
          }));
        },

        setStreamingEvents: (events) => {
          set((s) => ({
            tabs: patchActiveTab(s, (t) => ({
              ...t,
              streamingEvents: events,
              // Clear any prior buffered response so the viewer dispatches
              // unambiguously to the streaming view.
              response: null,
            })),
          }));
        },

        setStreamingEventsForTab: (tabId, events) => {
          set((s) => ({
            tabs: patchTab(s.tabs, tabId, (tab) => ({
              ...tab,
              streamingEvents: events,
              response: null,
            })),
          }));
        },

        clearStreamingEvents: () => {
          set((s) => ({
            tabs: patchActiveTab(s, (t) => {
              if (!t.streamingEvents) return t;
              const { streamingEvents: _drop, ...rest } = t;
              return rest;
            }),
          }));
        },

        clearStreamingEventsForTab: (tabId) => {
          set((s) => ({
            tabs: patchTab(s.tabs, tabId, (tab) => {
              if (!tab.streamingEvents) return tab;
              const { streamingEvents: _drop, ...rest } = tab;
              return rest;
            }),
          }));
        },

        setScriptResult: (result) => {
          set((s) => ({
            tabs: patchActiveTab(s, (t) => ({ ...t, scriptResult: result })),
          }));
        },

        setScriptResultForTab: (tabId, result) => {
          set((s) => ({
            tabs: patchTab(s.tabs, tabId, (tab) => ({ ...tab, scriptResult: result })),
          }));
        },

        setLoading: (loading, tabId) => {
          const state = get();
          let target: string | null = tabId ?? null;
          if (tabId === undefined) {
            target = loading ? state.activeTabId : (untaggedLoadingTabId ?? state.activeTabId);
            untaggedLoadingTabId = loading ? target : null;
          }
          // No tab to attribute it to (e.g. every tab closed): legacy flag.
          if (target === null) {
            set({ isLoading: loading });
            return;
          }
          const has = state.loadingTabIds.includes(target);
          const loadingTabIds = loading
            ? has
              ? state.loadingTabIds
              : [...state.loadingTabIds, target]
            : state.loadingTabIds.filter((id) => id !== target);
          set({ loadingTabIds, isLoading: loadingFor(loadingTabIds, state.activeTabId) });
        },

        setDirty: (dirty) => {
          set((s) => ({
            tabs: patchActiveTab(s, (t) => ({ ...t, isDirty: dirty })),
          }));
        },

        createNewRequest: (type) => {
          const request = defaultRequestForType(type);
          return get().openTab(request);
        },

        openTabWithMode: (mode) => {
          const request = createDefaultHttpRequest();
          const seed = MODE_DESCRIPTORS[mode].httpSeed;
          const modeRequest = seed
            ? {
                ...request,
                name: seed.name,
                method: seed.method,
                body: { type: seed.bodyType, raw: '' },
              }
            : request;
          const tab = createTabFromRequest(modeRequest, { modeOverride: mode });
          set((state) => ({
            tabs: [...state.tabs, tab],
            activeTabId: tab.id,
            isLoading: false,
          }));
          return tab.id;
        },

        renameTab: (tabId, name) => {
          const existing = get().tabs.find((t) => t.id === tabId);
          if (!existing || existing.request.name === name) return;
          set((s) => ({
            tabs: s.tabs.map((t) =>
              t.id === tabId ? { ...t, request: { ...t.request, name }, isDirty: true } : t
            ),
          }));
        },

        linkTabToSavedRequest: (tabId, savedRequestId) => {
          const existing = get().tabs.find((t) => t.id === tabId);
          if (!existing || (existing.savedRequestId === savedRequestId && !existing.isDirty))
            return;
          // The tab belongs to the new item now, also after that item is deleted.
          const link = ({ originItemId: _originItemId, ...tab }: RequestTab): RequestTab =>
            markSaved({ ...tab, savedRequestId });
          set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? link(t) : t)) }));
        },

        detachTabsFromSavedRequests: (savedRequestIds) => {
          const linked = (tab: RequestTab) =>
            Boolean(tab.savedRequestId && savedRequestIds.has(tab.savedRequestId));
          const current = get();
          if (!current.tabs.some(linked) && !current.closedTabs.some(linked)) return;
          const detach = (tab: RequestTab): RequestTab => {
            if (!linked(tab)) return tab;
            const { savedRequestId: _savedRequestId, ...detached } = markSaved(tab);
            return { ...detached, isDirty: true };
          };
          set((state) => ({
            tabs: state.tabs.map(detach),
            closedTabs: state.closedTabs.map(detach),
          }));
        },

        clearTabDirty: (tabId) => {
          const existing = get().tabs.find((t) => t.id === tabId);
          if (!existing?.isDirty && !existing?.savedItemChanged) return;
          set((s) => ({
            tabs: s.tabs.map((t) => (t.id === tabId ? markSaved(t) : t)),
          }));
        },

        getActiveTab: () => {
          const state = get();
          if (!state.activeTabId) return null;
          return state.tabs.find((t) => t.id === state.activeTabId) ?? null;
        },
      };
    },
    createPersistedStore<RequestState>({
      store: 'requestTabs',
      persistName: 'request-storage',
      version: REQUEST_STORE_VERSION,
      steps: requestMigrationSteps,
      // Coalesce writes: every keystroke in a URL/body/header field is a `set`,
      // and each persist write re-serializes (and on desktop re-encrypts) every
      // tab. The wrapper flushes on page hide so the last edit isn't lost.
      wrapStorage: (storage) => debouncedStorage(storage, 400, 2000),
      partialize: (state) => ({
        // streamingEvents: AsyncIterables can't serialize, and active streams
        // are intentionally aborted on page reload.
        // response: bodies can be tens of MB and already live in useHistoryStore;
        // rehydrate with response: null so the tab is restorable but doesn't
        // carry stale data on the hot path of every tab switch / write.
        tabs: state.tabs.map(
          ({ streamingEvents: _streamingEvents, response: _response, scriptResult, ...rest }) => ({
            ...rest,
            scriptResult: persistableScriptResult(scriptResult),
            // #896: MCP credentials never reach the browser's unencrypted IndexedDB.
            // Client-cert private material likewise (http.mtls capability).
            request: requestClientCertForPlatform(redactMcpRequestForWebPersistence(rest.request)),
            response: null,
          })
        ),
        activeTabId: state.activeTabId,
      }),
      // Fix-ups run inside `merge` so the repaired slice is part of the
      // hydrated state itself (a proper set), not an in-place mutation that
      // subscribers never see.
      merge: (persistedState, currentState) => {
        const merged = {
          ...currentState,
          ...((persistedState ?? {}) as Partial<RequestState>),
        } as RequestState;
        const tabs = Array.isArray(merged.tabs)
          ? rewriteAfterHydrate.scrubEach(merged.tabs, (tab) => {
              if (!tab?.request) return tab;
              const request = requestClientCertForPlatform(tab.request);
              return request === tab.request ? tab : { ...tab, request };
            })
          : [];
        if (tabs.length === 0) {
          // Ensure at least one tab exists so the page never renders empty.
          const blank = createTabFromRequest(createDefaultHttpRequest());
          return { ...merged, tabs: [blank], activeTabId: blank.id };
        }
        // Ensure activeTabId points to a real tab; fallback to first tab.
        if (!merged.activeTabId || !tabs.some((t) => t.id === merged.activeTabId)) {
          return { ...merged, tabs, activeTabId: tabs[0]?.id ?? null };
        }
        return { ...merged, tabs };
      },
      onRehydrate: (state) => {
        if (state) rewriteAfterHydrate.onHydrated(useRequestStore);
      },
    })
  )
);
