/**
 * Shared store selectors and active-tab hooks.
 *
 * Rule (zustand v5): a selector passed to a store hook must return a
 * primitive or a reference that already lives in the store (a tab, an array
 * field, ...). Never `.map`/`.filter`/`.slice` or build a new object inside a
 * selector: v5 compares with Object.is, so a fresh value every call means an
 * infinite render loop. If you need a derived collection, wrap the selector in
 * `useShallow` or derive it with `useMemo` from stable refs.
 */
import type {
  Response as ApiResponse,
  GrpcRequest,
  HistoryItem,
  HttpRequest,
  McpRequest,
  RequestTab,
  SseRequest,
  StreamEventLike,
} from '@/types';
import { DEFAULT_REQUEST_URLS, useRequestStore } from './useRequestStore';

interface HistoryState {
  history: HistoryItem[];
  favorites: string[];
}

export const selectHistoryCount = (state: HistoryState): number => state.history.length;

/** Returns the store's own array (stable ref), so no `useShallow` is needed. */
export const selectFavoriteIds = (state: HistoryState): string[] => state.favorites;

/**
 * Subscribe to one field of the active tab. `selector` must return a
 * primitive or a stable ref from the tab (see the rule above) — the consumer
 * then re-renders only when that value changes, not on every tab edit.
 * `selector` is called with null when there is no active tab.
 */
export function useActiveTabField<T>(selector: (tab: RequestTab | null) => T): T {
  return useRequestStore((s) =>
    selector(s.activeTabId ? (s.tabs.find((t) => t.id === s.activeTabId) ?? null) : null)
  );
}

/** The currently active tab, or null if none. */
export function useActiveTab(): RequestTab | null {
  return useRequestStore((s) =>
    s.activeTabId ? (s.tabs.find((t) => t.id === s.activeTabId) ?? null) : null
  );
}

/**
 * Just the active tab's id. Subscribes to a single primitive so the consumer
 * doesn't re-render on every tab field change.
 */
export function useActiveTabId(): string | null {
  return useRequestStore((s) => s.activeTabId);
}

/** The active tab's request, narrowed to the given type, or null if no tab or wrong type. */
export function useActiveRequest(type: 'http'): HttpRequest | null;
export function useActiveRequest(type: 'grpc'): GrpcRequest | null;
export function useActiveRequest(type: 'sse'): SseRequest | null;
export function useActiveRequest(type: 'mcp'): McpRequest | null;
export function useActiveRequest(
  type: 'http' | 'grpc' | 'sse' | 'mcp'
): HttpRequest | GrpcRequest | SseRequest | McpRequest | null {
  return useRequestStore((s) => {
    const tab = s.activeTabId ? s.tabs.find((t) => t.id === s.activeTabId) : null;
    if (!tab || tab.request.type !== type) return null;
    return tab.request as HttpRequest | GrpcRequest | SseRequest | McpRequest;
  });
}

/**
 * The active tab's HTTP request as the store holds it now (not as of the last
 * render), or null when the active tab is not HTTP. For event handlers that
 * may run before React re-renders after a store write.
 */
export function readActiveHttpRequest(): HttpRequest | null {
  const s = useRequestStore.getState();
  const tab = s.activeTabId ? s.tabs.find((t) => t.id === s.activeTabId) : null;
  return tab?.request.type === 'http' ? (tab.request as HttpRequest) : null;
}

/** The active tab when it is an untouched, unsaved blank HTTP request, else null. */
export function readPristineHttpTabId(): string | null {
  const s = useRequestStore.getState();
  const tab = s.tabs.find((t) => t.id === s.activeTabId);
  const pristine =
    tab?.request.type === 'http' &&
    tab.modeOverride === undefined &&
    !tab.isDirty &&
    tab.savedRequestId === undefined &&
    // Only an untouched default request: a tab opened from history or a share link is kept.
    (tab.request.url === '' || DEFAULT_REQUEST_URLS.get(tab.request.name) === tab.request.url);
  return pristine ? tab.id : null;
}

/** The active tab's last response, or null. */
export function useActiveResponse(): ApiResponse | null {
  return useRequestStore((s) => {
    const tab = s.activeTabId ? s.tabs.find((t) => t.id === s.activeTabId) : null;
    return tab?.response ?? null;
  });
}

/**
 * The active tab's in-flight streaming events iterator, or null. Components
 * branch on this to render `StreamingResponseViewer` instead of the buffered
 * Monaco view.
 */
export function useActiveStreamingEvents(): AsyncIterable<StreamEventLike> | null {
  return useRequestStore((s) => {
    const tab = s.activeTabId ? s.tabs.find((t) => t.id === s.activeTabId) : null;
    return tab?.streamingEvents ?? null;
  });
}
