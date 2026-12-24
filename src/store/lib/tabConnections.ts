import type { RequestTab } from '@/types';

/** Gives a tab a copy of the connection that was captured. */
export type RestoreTabConnection = (target: Pick<RequestTab, 'id' | 'savedRequestId'>) => void;

/** Capture the connection settings of a WebSocket / Socket.IO / Kafka / MQTT tab, if it has any. */
export type CaptureTabConnection = (
  tab: Pick<RequestTab, 'id' | 'modeOverride'>
) => RestoreTabConnection | null;

/**
 * Those tabs keep their settings in per-protocol connection stores, not in
 * `tab.request`, so copying or reopening the tab alone gives a blank
 * connection. The capture is bound at startup (`registry/bootstrap`) because
 * the request store must not import the protocol stores.
 */
let capture: CaptureTabConnection = () => null;

export function bindTabConnectionCapture(fn: CaptureTabConnection): void {
  capture = fn;
}

/** Copy `source`'s connection settings onto the new tab `target` (duplicate tab). */
export function copyTabConnection(source: RequestTab, target: RequestTab): void {
  capture(source)?.(target);
}

/** Captured connections of closed tabs, by closed tab id. Memory only, like `closedTabs`. */
const closed = new Map<string, RestoreTabConnection>();

const MAX_CLOSED_TABS = 20;

/**
 * Push closed tabs onto the reopen stack without live response/stream state.
 * Call it before their connections are cleaned up, so those can be captured.
 */
export function rememberClosed(stack: RequestTab[], closing: RequestTab[]): RequestTab[] {
  for (const tab of closing) {
    const restore = capture(tab);
    if (restore) closed.set(tab.id, restore);
  }
  const snapshots = closing.map(
    ({ streamingEvents: _streamingEvents, ...rest }) => ({ ...rest, response: null }) as RequestTab
  );
  const next = [...stack, ...snapshots].slice(-MAX_CLOSED_TABS);
  const reopenable = new Set(next.map((tab) => tab.id));
  for (const id of closed.keys()) if (!reopenable.has(id)) closed.delete(id);
  return next;
}

/** Give the reopened tab `target` the connection its closed tab had. */
export function restoreClosedConnection(closedTabId: string, target: RequestTab): void {
  closed.get(closedTabId)?.(target);
  closed.delete(closedTabId);
}
