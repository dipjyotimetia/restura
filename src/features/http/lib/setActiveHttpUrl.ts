import { v4 as uuidv4 } from 'uuid';
import { httpUrlPatch } from '@/features/http/lib/pathVariableRows';
import { readActiveHttpRequest } from '@/store/selectors';
import { useRequestStore } from '@/store/useRequestStore';
import type { HttpRequest } from '@/types';

/**
 * Set the active HTTP tab's URL from text the way the URL bar does: the query
 * goes into Params and `:name` segments into path variables. For code that
 * sets a URL itself (first-run demo, "Open as" HTTP). False when the active
 * tab is not HTTP or the update was rejected.
 */
export function setActiveHttpUrl(text: string, extra: Partial<HttpRequest> = {}): boolean {
  const request = readActiveHttpRequest();
  if (!request) return false;
  return useRequestStore
    .getState()
    .updateRequest({ ...httpUrlPatch(request, text, uuidv4), ...extra });
}
