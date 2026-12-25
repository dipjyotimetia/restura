import { OAuth2TokenError } from '@shared/auth/oauth2';
import { unwrapSecret } from '@shared/secrets/secret-ref';
import { SecretVariableReferenceError } from '@shared/variables/secret-variable-token';
import type { AuthConfig } from '@/types';
import {
  loginKey,
  rememberIssuedToken,
  scopeKey,
  shouldRefreshOAuth2,
  withNewestToken,
} from './loginSessions';
import { fetchRefreshToken, tokenExpiresAt } from './oauth2';
import { proxiedTokenFetch } from './oauth2-transport';
import { saveIssuedToken, type TokenHome } from './saveIssuedToken';

export interface RefreshOptions extends TokenHome {
  /** Stops waiting for the token, never the token request itself. */
  signal?: AbortSignal;
  /** Token fetch carrying the request's transport settings; app defaults otherwise. */
  tokenFetch?: typeof globalThis.fetch;
}

/** The token request under way for a login, and the scope it asks for. */
const inFlight = new Map<string, { scope: string; done: Promise<void> }>();

async function renew(auth: AuthConfig, fetch: typeof globalThis.fetch): Promise<void> {
  // The caller checked shouldRefreshOAuth2: refreshToken, tokenUrl and clientId are set.
  const o = auth.oauth2 as NonNullable<AuthConfig['oauth2']>;
  const used = unwrapSecret(o.refreshToken);
  const clientSecret = o.clientSecret !== undefined ? unwrapSecret(o.clientSecret) : '';
  const answer = await fetchRefreshToken({
    clientId: o.clientId as string,
    tokenUrl: o.tokenUrl as string,
    refreshToken: used,
    ...(clientSecret !== '' && { clientSecret }),
    ...(o.clientAuthentication !== undefined && { clientAuthentication: o.clientAuthentication }),
    ...(o.scope !== undefined && { scope: o.scope }),
    fetch,
  });
  const expiresAt = tokenExpiresAt(Date.now(), answer.expires_in);
  rememberIssuedToken(o, {
    accessToken: answer.access_token,
    refreshToken: answer.refresh_token || used,
    ...(answer.token_type !== undefined &&
      answer.token_type !== o.tokenType && { tokenType: answer.token_type }),
    ...(expiresAt !== undefined && { expiresAt }),
  });
}

/** `promise`, or the signal's reason as soon as it aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * `auth` with a token that is still good: refreshed when it is about to expire.
 *
 * A login is refreshed once at a time, whoever asks: two requests with the same
 * refresh token would look like token theft to a server that rotates it, which
 * then revokes the login. For the same reason a sent token request is never
 * aborted, and what it returns is saved where the login lives even when the
 * send that started it was cancelled. Requests that share a login but ask for
 * different scopes take turns, each with the refresh token of the one before.
 *
 * `auth` has its `{{vars}}` resolved; only the issued token is saved.
 */
export async function refreshOAuth2Auth(
  auth: AuthConfig,
  options: RefreshOptions = {}
): Promise<AuthConfig> {
  if (!shouldRefreshOAuth2(auth)) return auth;
  options.signal?.throwIfAborted();
  const save = () => saveIssuedToken(auth, options);
  const scope = scopeKey(auth.oauth2?.scope);
  let newest = withNewestToken(auth);
  while (shouldRefreshOAuth2(newest)) {
    const key = loginKey(newest.oauth2 as NonNullable<AuthConfig['oauth2']>);
    let pending = inFlight.get(key);
    if (pending && pending.scope !== scope) {
      await untilAborted(
        pending.done.catch(() => undefined),
        options.signal
      );
      newest = withNewestToken(auth);
      continue;
    }
    if (!pending) {
      const done = renew(newest, options.tokenFetch ?? proxiedTokenFetch).finally(() =>
        inFlight.delete(key)
      );
      pending = { scope, done };
      inFlight.set(key, pending);
    }
    await untilAborted(pending.done.then(save), options.signal);
    return withNewestToken(auth);
  }
  save();
  return newest;
}

/**
 * {@link refreshOAuth2Auth} for a send or a connect: a failed refresh must not
 * block it, so the existing token goes out and `warning` says so (the server
 * then answers 401 if it really expired).
 */
export async function refreshForSend(
  auth: AuthConfig,
  options: RefreshOptions = {}
): Promise<{ auth: AuthConfig; warning?: string }> {
  try {
    return { auth: await refreshOAuth2Auth(auth, options) };
  } catch (err) {
    options.signal?.throwIfAborted();
    // A token endpoint that returned a `{{…}}` value, or a refused secret
    // reference, is a policy refusal, not a network failure: nothing may be
    // sent, so it must not degrade to a warning.
    if (
      err instanceof SecretVariableReferenceError ||
      (err instanceof OAuth2TokenError && err.errorCode === 'invalid_token_value')
    ) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : 'unknown error';
    return {
      auth,
      warning: `OAuth2 token refresh failed (${reason}); sending with the existing token.`,
    };
  }
}
