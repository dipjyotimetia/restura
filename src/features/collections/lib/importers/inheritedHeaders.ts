import { v4 as uuid } from 'uuid';
import type { CollectionItem, KeyValue } from '@/types';

/**
 * Bruno, Hoppscotch, Insomnia and OpenCollection send a collection's or folder's
 * headers with every request below, and the closest scope wins per
 * (case-insensitive) key. Restura has no folder-level headers, so importers
 * materialise the effective inherited set on each request (fresh ids), ahead of
 * the request's own.
 */
export function mergeInheritedHeaders(inherited: KeyValue[], own: KeyValue[]): KeyValue[] {
  const ownKeys = new Set(own.map((h) => h.key.toLowerCase()));
  return [
    ...inherited
      .filter((h) => !ownKeys.has(h.key.toLowerCase()))
      .map((h) => ({ ...h, id: uuid() })),
    ...own,
  ];
}

/** Put the enabled headers of `items`' folders on the HTTP and WebSocket requests below them. */
export function applyFolderHeaders(
  items: CollectionItem[],
  inherited: KeyValue[],
  headersOf: (folder: CollectionItem) => KeyValue[]
): void {
  for (const item of items) {
    if (item.items) {
      const own = headersOf(item).filter((h) => h.enabled && h.key);
      applyFolderHeaders(item.items, mergeInheritedHeaders(inherited, own), headersOf);
    }
    const { request } = item;
    if (inherited.length > 0 && (request?.type === 'http' || request?.type === 'websocket')) {
      request.headers = mergeInheritedHeaders(inherited, request.headers);
    }
  }
}
