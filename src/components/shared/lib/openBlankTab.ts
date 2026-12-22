import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { requestUrlFocus } from '@/lib/shared/urlFocus';
import { useRequestStore } from '@/store/useRequestStore';
import type { RequestMode } from '@/types';
import { isConnectionMode } from '@/types';

/** Open an empty tab for `mode` with the cursor in its URL field. */
export function openBlankTab(mode: RequestMode): string {
  const store = useRequestStore.getState();
  requestUrlFocus();
  // A real RequestType gets a request of that type.
  if (!isConnectionMode(mode)) return store.createNewRequest(mode);
  const tabId = store.openTabWithMode(mode);
  // The echo URL is our starting point, not the user's edit: the tab stays clean.
  if (mode === 'graphql') {
    store.updateRequestForTab(tabId, { url: ECHO_URLS.graphql }, { keepClean: true });
  }
  return tabId;
}
