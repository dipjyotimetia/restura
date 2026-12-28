import { findAuthPlacement, storedAuth } from '@shared/auth/inheritance';
import { unwrapSecret } from '@shared/secrets/secret-ref';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { AuthConfig, Collection, CollectionItem, RequestTab } from '@/types';
import { type LoginSession, loginSession, scopeKey } from './loginSessions';
import { isRendererReadableSecret } from './readableSecret';
import { authScopeRequestId } from './savedItemRequestId';

type OAuth2Settings = NonNullable<AuthConfig['oauth2']>;

/** Where the login of one send is kept. */
export interface TokenHome {
  /** `request.id` of the request sent. */
  requestId?: string;
  /**
   * The auth the send picked, the request's own or an inherited one, as stored:
   * its `{{vars}}` not filled in. Tells which of the auths around the request the
   * login came from.
   */
  storedAuth?: AuthConfig | undefined;
}

/** A stored OAuth 2.0 login whose refresh token can be read here. */
function readableLogin(auth: AuthConfig | undefined): OAuth2Settings | undefined {
  const o = auth?.type === 'oauth2' ? auth.oauth2 : undefined;
  return o && isRendererReadableSecret(o.refreshToken) ? o : undefined;
}

/**
 * The stored auths a send with `home` took its login from. Only these may have
 * their `{{variable}}` refresh token replaced: the same text elsewhere can
 * stand for another login. A request with a login of its own never used the one
 * above it, and a changed tab never used the saved one.
 */
function homesOf(
  { requestId, storedAuth: sent }: TokenHome,
  { refreshTokens }: LoginSession
): ReadonlySet<AuthConfig | undefined> {
  const sentLogin = readableLogin(sent);
  if (!sentLogin) return new Set();
  const homes = new Set([sent]);
  if (requestId === undefined) return homes;
  const isSent = (auth: AuthConfig | undefined): boolean => {
    const o = readableLogin(auth);
    if (!o) return false;
    const held = unwrapSecret(o.refreshToken);
    return (
      o.tokenUrl === sentLogin.tokenUrl &&
      o.clientId === sentLogin.clientId &&
      scopeKey(o.scope) === scopeKey(sentLogin.scope) &&
      // A long run still holds the variable that an earlier refresh replaced.
      (held === unwrapSecret(sentLogin.refreshToken) || refreshTokens.has(held))
    );
  };
  const own = useRequestStore
    .getState()
    .tabs.filter((tab) => tab.request.id === requestId)
    .map((tab): AuthConfig | undefined => tab.request.auth);
  const above: Array<AuthConfig | undefined> = [];
  const savedId = authScopeRequestId(requestId);
  for (const collection of useCollectionStore.getState().collections) {
    const placement = findAuthPlacement(collection, savedId);
    if (!placement) continue;
    own.push(storedAuth(placement.item));
    above.push(placement.above?.auth);
  }
  const used = own.some(isSent) ? own : above;
  for (const auth of used.filter(isSent)) homes.add(auth);
  return homes;
}

/** Folds an issued token into a stored auth, or returns undefined when there is nothing to save. */
type Fold = (auth: AuthConfig | undefined) => AuthConfig | undefined;

/** `sent` is the login as sent, its `{{vars}}` filled in. */
function foldOf(
  sent: OAuth2Settings,
  session: LoginSession,
  issued: Pick<OAuth2Settings, 'tokenType' | 'expiresAt'> & { accessToken: string },
  home: TokenHome
): Fold {
  const { refreshToken, refreshTokens } = session;
  const homes = homesOf(home, session);
  const asWritten = home.storedAuth?.oauth2;
  /**
   * A copy of the login elsewhere: one of its refresh tokens, for the same client
   * at the same endpoint. A variable there counts when it is the same text.
   */
  const isCopy = (o: OAuth2Settings, held: string): boolean =>
    refreshTokens.has(held) &&
    (o.tokenUrl === sent.tokenUrl || o.tokenUrl === asWritten?.tokenUrl) &&
    (o.clientId === sent.clientId || o.clientId === asWritten?.clientId);
  /** The access token is only for what was asked for, so nothing may be left to a variable. */
  const takesAccessToken = (o: OAuth2Settings): boolean =>
    o.tokenUrl === sent.tokenUrl &&
    o.clientId === sent.clientId &&
    scopeKey(o.scope) === scopeKey(sent.scope);

  return (auth) => {
    const o = readableLogin(auth);
    if (!o) return undefined;
    const held = unwrapSecret(o.refreshToken);
    const isHome = homes.has(auth);
    if (!isHome && !isCopy(o, held)) return undefined;
    // A variable stays until the server replaces the token it stands for.
    const keepsRefreshToken =
      held === refreshToken || (held.includes('{{') && refreshTokens.size === 1);
    const keepsAccessToken =
      !(isHome || takesAccessToken(o)) ||
      (isRendererReadableSecret(o.accessToken) &&
        unwrapSecret(o.accessToken) === issued.accessToken);
    if (keepsRefreshToken && keepsAccessToken) return undefined;
    const next = { ...o };
    if (!keepsRefreshToken) next.refreshToken = { kind: 'inline', value: refreshToken };
    if (!keepsAccessToken) {
      // Without a new expiry the lifetime is unknown; the old one has passed.
      delete next.expiresAt;
      Object.assign(next, issued, { accessToken: { kind: 'inline', value: issued.accessToken } });
    }
    return { ...auth, oauth2: next } as AuthConfig;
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
 * replaced refresh token would end the login the next time it is used; one that
 * asks for another scope gets that refresh token and keeps its own access token.
 * `sent` is the auth of the send with its `{{vars}}` filled in.
 */
export function saveIssuedToken(sent: AuthConfig, home: TokenHome): void {
  const session = loginSession(sent);
  const issued = session?.access.get(scopeKey(sent.oauth2?.scope));
  if (!sent.oauth2 || !session || !issued) return;
  const fold = foldOf(sent.oauth2, session, issued, home);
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
