import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { sourceUrlOf } from '@/components/shared/lib/openAs';
import { requestChipProps } from '@/components/ui/spatial/RequestChip';
import { MODE_DESCRIPTORS } from '@/features/registry/modes';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { splitCloseAll, splitCloseOthers, splitCloseToRight } from '@/store/lib/tabPinning';
import {
  DEFAULT_REQUEST_NAMES,
  DEFAULT_REQUEST_URLS,
  useRequestStore,
} from '@/store/useRequestStore';
import type { RequestTab } from '@/types';
import { isConnectionMode } from '@/types';

// Tab strip model: pure helpers the strip, the command palette and the
// workspace shortcuts share. Kept out of TabBar.tsx so the component stays small.

/**
 * Move a tab one place left (-1) or right (+1); a no-op at either edge. The
 * keyboard alternative to dragging (context menu + the move-tab shortcuts).
 */
export function moveTab(tabId: string, step: 1 | -1): void {
  const { tabs, reorderTabs } = useRequestStore.getState();
  const ids = tabs.map((t) => t.id);
  const from = ids.indexOf(tabId);
  const to = from + step;
  if (from === -1 || to < 0 || to >= ids.length) return;
  ids.splice(from, 1);
  ids.splice(to, 0, tabId);
  reorderTabs(ids);
}

/** Whether `moveTab` can shift the tab at `index` by `step`: not past an edge or the pinned boundary. */
export function canMoveTab(
  tabs: readonly Pick<RequestTab, 'pinned'>[],
  index: number,
  step: 1 | -1
): boolean {
  const neighbour = tabs[index + step];
  return neighbour !== undefined && Boolean(neighbour.pinned) === Boolean(tabs[index]?.pinned);
}

/** `/{{id}}` and `/é` as typed, not as the escapes URL parsing makes of them. */
function readable(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

const NEW_REQUEST = 'New request';

// When a tab still carries a default auto-assigned name ("New Request",
// "New gRPC Request", …), several open tabs become indistinguishable — fall
// back to the request's host+path once the user has actually pointed it
// somewhere. Several request types pre-fill a non-empty echo URL rather than
// starting blank, so "has a URL" alone can't signal user intent — compare
// against that type's own default URL instead, and only swap once it diverges.
//
// A tab with no address of its own reads "New request" whatever its protocol: the
// chip beside the title says that. The stored default names are data. A socket
// tab rides a placeholder HTTP request; its address is in its protocol's store.
export function tabDisplayName(tab: Pick<RequestTab, 'id' | 'request' | 'modeOverride'>): string {
  const { request } = tab;
  const name = request.name.trim();
  if (!name || !DEFAULT_REQUEST_NAMES.has(name)) return name || NEW_REQUEST;
  const mode = tab.modeOverride;
  if (name === 'New Request' && mode && isConnectionMode(mode)) {
    const address = mode === 'graphql' ? '' : sourceUrlOf(tab).trim();
    const defaultAddress = mode === 'socketio' ? ECHO_URLS.socketio : ECHO_URLS.websocket;
    return address && address !== defaultAddress ? hostAndPath(address) : NEW_REQUEST;
  }
  const url = request.url?.trim() ?? '';
  const defaultUrl = DEFAULT_REQUEST_URLS.get(name) ?? '';
  return url && url !== defaultUrl ? hostAndPath(url) : NEW_REQUEST;
}

/**
 * The tab's name for a screen reader. The dots on the chip are hidden from it,
 * so their meaning is in the name, and so is the protocol of an unnamed tab.
 */
export function tabAccessibleName(tab: RequestTab, isLive: boolean): string {
  const name = tabDisplayName(tab);
  return [
    name,
    name === NEW_REQUEST && MODE_DESCRIPTORS[tab.modeOverride ?? tab.request.type].label,
    tab.pinned && 'pinned',
    tab.isDirty && 'unsaved changes',
    isLive && 'live connection',
  ]
    .filter(Boolean)
    .join(', ');
}

function hostAndPath(url: string): string {
  try {
    // `localhost:3000/x` is a host and port, not a "localhost:" scheme.
    const u = new URL(url.startsWith('{{') ? url : withDefaultScheme(url));
    return `${u.host}${u.pathname === '/' ? '' : readable(u.pathname)}`;
  } catch {
    // Not parseable yet (partial input or {{var}} prefix) — show it raw.
    return url;
  }
}

/** Renders the caller again when a socket tab's address, and so its title, changes. */
export function useSocketTabTitles(tabs: readonly RequestTab[]): void {
  const addresses = () => tabs.map((tab) => (tab.modeOverride ? sourceUrlOf(tab) : '')).join('\n');
  useWebSocketStore(addresses);
  useSocketIOStore(addresses);
}

/** Window event asking the strip to close the active tab (with the unsaved-changes prompt). */
export const CLOSE_ACTIVE_TAB_EVENT = 'restura:close-active-tab';

export type BulkClose = { kind: 'others' | 'right'; id: string } | { kind: 'all' };

/** The tabs a bulk close would remove: the same rules the store applies, pinned tabs stay. */
export function tabsClosedBy(tabs: RequestTab[], bulk: BulkClose): RequestTab[] {
  if (bulk.kind === 'all') return splitCloseAll(tabs).removed;
  if (bulk.kind === 'others') return splitCloseOthers(tabs, bulk.id).removed;
  const idx = tabs.findIndex((t) => t.id === bulk.id);
  return idx === -1 ? [] : splitCloseToRight(tabs, idx).removed;
}

/**
 * The protocol a tab's chip shows. A saved GraphQL request is an HTTP request
 * with a GraphQL body and no mode override, so it reads as GraphQL here as in
 * the sidebar and the palette. `tabMode` stays the source for "Open as".
 */
export function tabChipProtocol(tab: RequestTab): string {
  return tab.modeOverride ?? requestChipProps(tab.request).type ?? tab.request.type;
}
