import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { isConfiguredAuth } from './authInheritance';

type Owner = { kind: 'collection'; id: string } | { kind: 'folder'; id: string };

/** The node (folder, else collection) whose configured auth `requestId` inherits. */
function findAuthOwner(collection: Collection, requestId: string): Owner | undefined {
  const root: Owner | undefined = isConfiguredAuth(collection.auth)
    ? { kind: 'collection', id: collection.id }
    : undefined;
  const visit = (items: CollectionItem[], current: Owner | undefined): Owner | undefined => {
    for (const item of items) {
      if (item.type === 'request' && item.request?.id === requestId) return current;
      if (item.items) {
        const next: Owner | undefined = isConfiguredAuth(item.auth)
          ? { kind: 'folder', id: item.id }
          : current;
        const found = visit(item.items, next);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  return visit(collection.items, root);
}

/**
 * Write a token refreshed for an INHERITED auth back onto the folder/collection
 * that owns it. Without this a rotating refresh token is consumed and lost, and
 * the next send fails with `invalid_grant`. Returns whether a node was updated.
 */
export function persistRefreshedInheritedAuth(requestId: string, refreshed: AuthConfig): boolean {
  const store = useCollectionStore.getState();
  for (const collection of store.collections) {
    const owner = findAuthOwner(collection, requestId);
    if (!owner) continue;
    if (owner.kind === 'collection') store.updateCollection(owner.id, { auth: refreshed });
    else store.updateAnyCollectionItem(owner.id, { auth: refreshed });
    return true;
  }
  return false;
}
