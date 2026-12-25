import { unwrapSecret } from '@shared/secrets/secret-ref';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig, Collection, CollectionItem, RequestTab } from '@/types';
import { findAuthPlacement, storedAuth } from './authInheritance';
import type { LoginSession } from './loginSessions';
import { isRendererReadableSecret } from './readableSecret';
import { authScopeRequestId } from './savedItemRequestId';

/** Where the login of one send is kept. */
export interface TokenHome {
  /** `request.id` of the request sent, whose own or inherited auth the login is. */
  requestId?: string;
  /** The auth as stored, for a login kept outside a request tab (a WebSocket connection). */
  storedAuth?: AuthConfig;
}

/**
 * The stored auths a send with `home` took its login from. Only these may have
 * their `{{variable}}` refresh token replaced: the same text elsewhere can
 * stand for another login.
 */
function homesOf(home: TokenHome): ReadonlySet<AuthConfig | undefined> {
  const homes = new Set<AuthConfig | undefined>([home.storedAuth]);
  if (home.requestId === undefined) return homes;
  for (const tab of useRequestStore.getState().tabs) {
    if (tab.request.id === home.requestId) homes.add(tab.request.auth);
  }
  const savedId = authScopeRequestId(home.requestId);
  for (const collection of useCollectionStore.getState().collections) {
    const placement = findAuthPlacement(collection, savedId);
    if (placement) homes.add(storedAuth(placement.item)).add(placement.above?.auth);
  }
  return homes;
}

/** Folds an issued token into a stored auth, or returns undefined when there is nothing to save. */
type Fold = (auth: AuthConfig | undefined) => AuthConfig | undefined;

function foldOf({ newest, refreshTokens }: LoginSession, home: TokenHome): Fold {
  const homes = homesOf(home);
  return (auth) => {
    const o = auth?.oauth2;
    if (auth?.type !== 'oauth2' || !o || !isRendererReadableSecret(o.refreshToken))
      return undefined;
    const held = unwrapSecret(o.refreshToken);
    const templated = held.includes('{{');
    if (templated ? !homes.has(auth) : !refreshTokens.has(held)) return undefined;
    // A variable stays until the server replaces the token it stands for.
    const keepsVariable = templated && refreshTokens.size === 1;
    if (
      o.accessToken !== undefined &&
      isRendererReadableSecret(o.accessToken) &&
      unwrapSecret(o.accessToken) === newest.accessToken &&
      (keepsVariable || held === newest.refreshToken)
    ) {
      return undefined;
    }
    const { expiresAt: _staleExpiry, ...rest } = o;
    const { refreshToken, ...issued } = newest;
    return {
      ...auth,
      oauth2: {
        ...rest,
        ...issued,
        accessToken: { kind: 'inline', value: newest.accessToken },
        ...(keepsVariable ? {} : { refreshToken: { kind: 'inline', value: refreshToken } }),
      },
    };
  };
}

/** Save into one collection; returns the ids of the requests that changed. */
function saveToCollection(collection: Collection, fold: Fold): string[] {
  const store = useCollectionStore.getState();
  const own = fold(collection.auth);
  if (own) store.updateCollection(collection.id, { auth: own });
  const changed: string[] = [];
  const visit = (items: readonly CollectionItem[]): void => {
    for (const item of items) {
      const auth = fold(storedAuth(item));
      if (auth && item.request) {
        const request = { ...item.request, auth } as NonNullable<CollectionItem['request']>;
        store.updateCollectionItem(collection.id, item.id, { request });
        changed.push(item.id);
      } else if (auth) {
        store.updateCollectionItem(collection.id, item.id, { auth });
      }
      if (item.items) visit(item.items);
    }
  };
  visit(collection.items);
  return changed;
}

/**
 * Save a refreshed login everywhere it is kept: collections, folders, saved
 * requests, open and closed tabs, WebSocket connections. A copy left with the
 * replaced refresh token would end the login the next time it is used.
 */
export function saveIssuedToken(session: LoginSession, home: TokenHome): void {
  const fold = foldOf(session, home);
  const savedItems = new Set<string>();
  for (const collection of useCollectionStore.getState().collections) {
    for (const id of saveToCollection(collection, fold)) savedItems.add(id);
  }

  const requests = useRequestStore.getState();
  for (const tab of requests.tabs) {
    const auth = fold(tab.request.auth);
    // The saved request got the same token, so the tab still equals it.
    const keepClean = tab.savedRequestId !== undefined && savedItems.has(tab.savedRequestId);
    if (auth) requests.updateRequestForTab(tab.id, { auth }, { keepClean });
  }
  if (requests.closedTabs.some((tab) => fold(tab.request.auth))) {
    const closedTabs = requests.closedTabs.map((tab): RequestTab => {
      const auth = fold(tab.request.auth);
      return auth ? { ...tab, request: { ...tab.request, auth } as RequestTab['request'] } : tab;
    });
    useRequestStore.setState({ closedTabs });
  }

  const sockets = useWebSocketStore.getState();
  for (const connection of Object.values(sockets.connections)) {
    const auth = fold(connection.auth);
    if (auth) sockets.setAuth(connection.id, auth);
  }
}
