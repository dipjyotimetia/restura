import { useRequestStore } from '@/store/useRequestStore';

/**
 * One in-flight send per tab: tabId → its abort controller. Module-scoped so a
 * request keeps its controller across a builder remount (switching to a gRPC
 * tab and back), and per tab so Cancel only aborts the visible tab's send and
 * other tabs can send meanwhile. Doubles as the synchronous in-flight latch.
 */
export const inFlightSends = new Map<string, AbortController>();

let tabCloseWatcherInstalled = false;

/**
 * Closing a tab aborts its in-flight send: otherwise its scripts, cookie writes
 * and history entry would still run for a tab the user already dismissed.
 * Module-scoped (installed once, on the first send) so it also fires while no
 * HTTP builder is mounted, e.g. the HTTP tab is closed from a gRPC tab.
 */
export function ensureTabCloseWatcher(): void {
  if (tabCloseWatcherInstalled) return;
  tabCloseWatcherInstalled = true;
  useRequestStore.subscribe((state) => {
    for (const [tabId, controller] of inFlightSends) {
      if (!state.tabs.some((tab) => tab.id === tabId)) controller.abort();
    }
  });
}
