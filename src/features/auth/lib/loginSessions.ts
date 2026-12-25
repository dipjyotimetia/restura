import { unwrapSecret } from '@shared/secrets/secret-ref';
import type { AuthConfig } from '@/types';
import { isRendererReadableSecret } from './readableSecret';

type OAuth2Settings = NonNullable<AuthConfig['oauth2']>;

/** What a token endpoint issued for a refresh; `refreshToken` is the one to use next. */
export interface IssuedToken {
  accessToken: string;
  refreshToken: string;
  tokenType?: string;
  expiresAt?: number;
}

export interface LoginSession {
  newest: IssuedToken;
  /** Every refresh token this login has had since the app started. */
  refreshTokens: Set<string>;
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

/** Record what the refresh of `o` returned. */
export function rememberIssuedToken(o: OAuth2Settings, issued: IssuedToken): void {
  const key = loginKey(o);
  const session = sessions.get(key) ?? {
    newest: issued,
    refreshTokens: new Set([unwrapSecret(o.refreshToken)]),
  };
  session.newest = issued;
  session.refreshTokens.add(issued.refreshToken);
  sessions.set(key, session);
  sessions.set(loginKey(o, issued.refreshToken), session);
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
 * `auth` with an issued token in it. No `expiresAt` means that the token's
 * lifetime is unknown: the old, already passed expiry goes, or every send would
 * refresh again.
 */
export function withIssuedToken(auth: AuthConfig, issued: IssuedToken): AuthConfig {
  const { expiresAt: _staleExpiry, ...rest } = auth.oauth2 as OAuth2Settings;
  return { ...auth, oauth2: { ...rest, ...issued } };
}

/** An (almost) expired login with the newest token this session has for it; else `auth` itself. */
export function withNewestToken(auth: AuthConfig, nowMs = Date.now()): AuthConfig {
  if (!shouldRefreshOAuth2(auth, nowMs)) return auth;
  const session = loginSession(auth);
  return session ? withIssuedToken(auth, session.newest) : auth;
}
