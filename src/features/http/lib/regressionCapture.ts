import type { CollectionItem } from '@/types';

export interface RegressionCapture {
  responseId: string;
  requestId: string;
  collectionId: string;
  /**
   * Folder names and the request name: the request's stable identity on disk.
   * 'ambiguous' when another request shares it, so the case can't be saved.
   */
  requestPath: string[] | 'ambiguous';
  status: number;
  token: string;
}
const byTab = new Map<string, RegressionCapture>();

export function clearRegressionCapture(tabId: string): void {
  byTab.delete(tabId);
}

/**
 * The request's name path inside its collection, the same key the collection's
 * path-keyed extensions use. In-memory item IDs change on every load, so they
 * can't identify a saved case. Two requests with the same path are ambiguous.
 */
export function requestNamePath(
  items: CollectionItem[] | undefined,
  requestId: string
): string[] | 'ambiguous' | undefined {
  const paths = new Map<string, number>();
  let found: string[] | undefined;
  const walk = (list: CollectionItem[] | undefined, parents: string[]) => {
    for (const item of list ?? []) {
      const path = [...parents, item.name];
      if (item.type === 'folder') {
        walk(item.items, path);
        continue;
      }
      const key = JSON.stringify(path);
      paths.set(key, (paths.get(key) ?? 0) + 1);
      if (item.id === requestId) found = path;
    }
  };
  walk(items, []);
  if (!found) return undefined;
  // `found` was counted above, so its key is always present.
  return Number(paths.get(JSON.stringify(found))) > 1 ? 'ambiguous' : found;
}

export function markRegressionCapture(
  tabId: string,
  requestId: string | undefined,
  collection: { id: string; items?: CollectionItem[] } | undefined,
  response: {
    id: string;
    status: number;
    partial?: boolean;
    bodyNotice?: string;
    regressionToken?: string;
  }
): void {
  const requestPath = requestId ? requestNamePath(collection?.items, requestId) : undefined;
  if (
    !response.regressionToken ||
    !requestId ||
    !collection ||
    !requestPath ||
    (Array.isArray(requestPath) &&
      (requestPath.length > 32 || requestPath.some((part) => !part || part.length > 256))) ||
    response.status < 100 ||
    response.status > 599 ||
    response.partial ||
    response.bodyNotice
  )
    return;
  const capture = {
    responseId: response.id,
    requestId,
    collectionId: collection.id,
    requestPath,
    status: response.status,
    token: response.regressionToken,
  };
  if (byTab.size >= 100 && !byTab.has(tabId)) {
    // Map keys iterate in insertion order: drop the oldest capture.
    for (const oldest of byTab.keys()) {
      byTab.delete(oldest);
      break;
    }
  }
  byTab.set(tabId, capture);
}

export function getRegressionCapture(tabId: string | undefined, responseId: string | undefined) {
  const capture = tabId ? byTab.get(tabId) : undefined;
  return capture?.responseId === responseId ? capture : undefined;
}
