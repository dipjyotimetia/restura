import { useRequestStore } from '@/store/useRequestStore';
import type { FormDataItem, RequestBody } from '@/types';

/**
 * Body writes bound to one tab, merged into that tab's body as the store holds
 * it now. File pickers write after an `await`, by which time another tab may be
 * active (one builder serves every HTTP tab), so they must not use the
 * active-tab `updateRequest` or a body captured by an earlier render.
 */
function updateHttpBodyOfTab(tabId: string, next: (body: RequestBody) => RequestBody | null) {
  const store = useRequestStore.getState();
  const tab = store.tabs.find((candidate) => candidate.id === tabId);
  if (tab?.request.type !== 'http') return;
  const body = next(tab.request.body);
  if (body) store.updateRequestForTab(tabId, { body });
}

/** A picked binary body file's base64 bytes. */
export function writeBinaryBodyToTab(tabId: string, raw: string): void {
  updateHttpBodyOfTab(tabId, (body) => ({ ...body, raw }));
}

/** A picked form-data file, patched onto its row. */
export function patchFormDataItemOnTab(
  tabId: string,
  id: string,
  patch: Partial<FormDataItem>
): void {
  updateHttpBodyOfTab(tabId, (body) =>
    body.formData
      ? {
          ...body,
          formData: body.formData.map((item) => (item.id === id ? { ...item, ...patch } : item)),
        }
      : null
  );
}
