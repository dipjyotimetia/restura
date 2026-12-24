import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { isConfiguredAuth } from './authInheritance';
import { authScopeRequestId } from './savedItemRequestId';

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
  const lookupId = authScopeRequestId(requestId);
  for (const collection of store.collections) {
    const owner = findAuthOwner(collection, lookupId);
    if (!owner) continue;
    if (owner.kind === 'collection') store.updateCollection(owner.id, { auth: refreshed });
    else store.updateAnyCollectionItem(owner.id, { auth: refreshed });
    return true;
  }
  return false;
}

/**
 * Persist a token refreshed during a send. Auth the request owns goes back onto
 * the request (`saveOwn`); a refreshed *inherited* auth must not be materialised
 * onto the request, so it is written to the folder/collection that owns it (a
 * rotating refresh token would otherwise be lost and the next refresh fail).
 */
export function persistRefreshedSendAuth(
  request: { id: string; auth?: AuthConfig },
  inherited: boolean,
  refreshed: AuthConfig | undefined,
  saveOwn: (auth: AuthConfig) => void
): void {
  if (!refreshed) return;
  if (request.auth?.type === 'oauth2') saveOwn(refreshed);
  else if (inherited) persistRefreshedInheritedAuth(request.id, refreshed);
}
