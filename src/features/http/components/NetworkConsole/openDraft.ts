import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { applyUrlInput } from '@/features/http/lib/urlQuery';
import { CONSOLE_REDACTED } from '@/lib/shared/console-sanitization';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';

/** Shown with every opened draft: the console never stored the credentials. */
export const DRAFT_CREDENTIALS_NOTE = 'Credentials are left out. Add them again before sending.';

const isMasked = (value: string): boolean =>
  value.includes(CONSOLE_REDACTED) || value.includes(encodeURIComponent(CONSOLE_REDACTED));

/**
 * Open a captured HTTP request in the editor. A new tab is the default, so a
 * draft never replaces unsaved work; `current-tab` is for the explicit menu
 * item and still opens a new tab when the active one is not HTTP.
 */
export function openHttpDraft(
  request: HttpRequest,
  target: 'new-tab' | 'current-tab' = 'new-tab'
): void {
  // The editor keeps query parameters as rows, not in the URL.
  const { url, params: rows } = applyUrlInput(request.url, request.params, uuidv4);
  // A masked value stays visible but switched off, so `[REDACTED]` is never sent.
  const params = rows.map((row) => (isMasked(row.value) ? { ...row, enabled: false } : row));
  const draft: HttpRequest = { ...request, url, params };

  // Read at click time: subscribing to the active tab would re-render every
  // console row on each keystroke in the request editor.
  const { tabs, activeTabId, openTab, updateRequest } = useRequestStore.getState();
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  if (target === 'current-tab' && activeTab?.request.type === 'http') {
    const { method, headers, body, auth } = draft;
    updateRequest({ method, url, headers, params, body, auth });
  } else {
    openTab(draft, { switchTo: true });
  }
  toast.success('Opened safe HTTP draft', { description: DRAFT_CREDENTIALS_NOTE });
}
