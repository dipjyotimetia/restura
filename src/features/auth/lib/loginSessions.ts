import { unwrapSecret } from '@shared/secrets/secret-ref';
import type { AuthConfig } from '@/types';
import { isRendererReadableSecret } from './readableSecret';

type OAuth2Settings = NonNullable<AuthConfig['oauth2']>;

/** An access token, for the one scope it was asked for. */
interface AccessToken {
  accessToken: string;
  tokenType?: string;
  expiresAt?: number;
}

/** What a token endpoint issued for a refresh; `refreshToken` is the one to use next. */
interface IssuedToken extends AccessToken {
  refreshToken: string;
}

export interface LoginSession {
  /** The refresh token to use next, whatever the scope. */
  refreshToken: string;
  /** Every refresh token this login has had since the app started. */
  refreshTokens: Set<string>;
  /** The newest access token of each scope ({@link scopeKey}) asked for. */
  access: Map<string, AccessToken>;
}

const REFRESH_SKEW_MS = 60_000;

/**
 * The OAuth 2.0 logins refreshed in this session, found by any refresh token
 * they have had. A run, a load test or an open tab can still hold one the
 * server has already replaced; sending it again makes a server with refresh
 * token rotation revoke the whole login.
 */
const sessions = new Map<string, LoginSession>();

/** Identifies a login by the endpoint, the client and one of its refresh tokens. */
export function loginKey(o: OAuth2Settings, refreshToken = unwrapSecret(o.refreshToken)): string {
  return JSON.stringify([o.tokenUrl, o.clientId, refreshToken]);
}

export function loginSession(auth: AuthConfig): LoginSession | undefined {
  return auth.oauth2 && sessions.get(loginKey(auth.oauth2));
}

/** A scope whatever the order of its names: one login can hold a token for each of several. */
export function scopeKey(scope = ''): string {
  return scope.split(/\s+/).filter(Boolean).sort().join(' ');
}

/** Record what the refresh of `o` returned. */
export function rememberIssuedToken(o: OAuth2Settings, issued: IssuedToken): void {
  const { refreshToken, ...access } = issued;
  const key = loginKey(o);
  const session = sessions.get(key) ?? {
    refreshToken,
    refreshTokens: new Set([unwrapSecret(o.refreshToken)]),
    access: new Map(),
  };
  session.refreshToken = refreshToken;
  session.refreshTokens.add(refreshToken);
  session.access.set(scopeKey(o.scope), access);
  sessions.set(key, session);
  sessions.set(loginKey(o, refreshToken), session);
}

export function shouldRefreshOAuth2(auth: AuthConfig, nowMs = Date.now()): boolean {
  if (auth.type !== 'oauth2') return false;
  const o = auth.oauth2;
  if (!o?.refreshToken || !o.tokenUrl || !o.clientId) return false;
  if (!o.expiresAt) return false;
  // The renderer cannot refresh against a keychain handle or an external-vault
  // reference — plaintext lives only in the main process / the vault, and the
  // renderer would read a masked placeholder. Skip refresh; the expired token
  // surfaces a 401 from upstream, the same UX as when refresh isn't configured.
  // A `{{variable}}` left in one is a secret that only main resolves, or unknown.
  const usable = (secret: OAuth2Settings['refreshToken']) =>
    isRendererReadableSecret(secret) && !unwrapSecret(secret ?? '').includes('{{');
  if (!usable(o.refreshToken) || !usable(o.clientSecret)) return false;
  return o.expiresAt - nowMs <= REFRESH_SKEW_MS;
}

/**
 * An (almost) expired login with the newest tokens this session has for it; else
 * `auth` itself. Where only other scopes were refreshed it gets the refresh token
 * to use next and stays expired. A token without `expiresAt` has an unknown
 * lifetime: the old, already passed expiry goes, or every send would refresh again.
 */
export function withNewestToken(auth: AuthConfig, nowMs = Date.now()): AuthConfig {
  if (!shouldRefreshOAuth2(auth, nowMs)) return auth;
  const session = loginSession(auth);
  if (!session) return auth;
  const { refreshToken } = session;
  const o = auth.oauth2 as OAuth2Settings;
  const access = session.access.get(scopeKey(o.scope));
  if (!access) return { ...auth, oauth2: { ...o, refreshToken } };
  const { expiresAt: _staleExpiry, ...rest } = o;
  return { ...auth, oauth2: { ...rest, ...access, refreshToken } };
}
