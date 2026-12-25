import { toast } from 'sonner';
import { resolveEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { shouldRefreshOAuth2 } from '@/features/auth/lib/loginSessions';
import { createProxiedTokenFetch } from '@/features/auth/lib/oauth2-transport';
import { resolveAuthVariables } from '@/features/auth/lib/resolveAuthVariables';
import { resolveInheritedAuthFor } from '@/features/auth/lib/resolveInheritedAuthFor';
import type { TokenHome } from '@/features/auth/lib/saveIssuedToken';
import { refreshForSend } from '@/features/auth/lib/tokenRefresh';
import { buildDesktopTransportConfig } from '@/features/http/lib/desktopTransportConfig';
import { resolveEffectiveSettings } from '@/features/http/lib/effectiveSettings';
import { useSettingsStore } from '@/store/useSettingsStore';
import type { AuthConfig } from '@/types';
import { type ConnectRefusal, type ConnectScope, createConnectScope } from './connectSpec';
import { resolveRequestScopeText } from './resolveRequestScope';

/** Token fetch with the app-wide TLS, certificate and proxy settings: a stream has none of its own. */
const streamTokenFetch = createProxiedTokenFetch((url) => {
  const { settings } = useSettingsStore.getState();
  return buildDesktopTransportConfig(resolveEffectiveSettings(undefined, settings), settings, url);
});

/**
 * Refresh a stream's OAuth 2.0 login before it opens, as an HTTP send does.
 * `auth` has its `{{vars}}` resolved. A failed refresh is shown and the
 * existing token goes out.
 */
export async function refreshStreamAuth(
  auth: AuthConfig,
  home: TokenHome & { signal?: AbortSignal }
): Promise<AuthConfig> {
  if (!shouldRefreshOAuth2(auth)) return auth;
  const refreshed = await refreshForSend(auth, { ...home, tokenFetch: streamTokenFetch });
  if (refreshed.warning) toast.warning(refreshed.warning, { id: 'oauth2-refresh' });
  return refreshed.auth;
}

/** Resolves to a refusal when nothing may be sent. */
export type LoginRefresh = () => Promise<ConnectRefusal | undefined>;

/**
 * {@link refreshStreamAuth} for a live connect: how to refresh the login that
 * `target` is about to use, or undefined when it needs none (then a connect
 * does not wait). To run before the matching `resolve…Connect`, which picks up
 * the new token (`withNewestToken`). A field that does not resolve is left for
 * the connect itself to report.
 */
export function expiringLogin(
  target: { requestId: string | undefined; auth: AuthConfig | undefined },
  scope: ConnectScope = createConnectScope()
): LoginRefresh | undefined {
  const { requestId, auth: own = { type: 'none' } } = target;
  const inherited = requestId ? resolveInheritedAuthFor({ id: requestId, auth: own }) : undefined;
  const storedAuth = resolveEffectiveAuth(own, inherited?.auth);
  let auth: AuthConfig;
  try {
    auth = resolveAuthVariables(storedAuth, (text) => resolveRequestScopeText(text, scope, 'auth'));
  } catch {
    return undefined;
  }
  if (!shouldRefreshOAuth2(auth)) return undefined;
  return async () => {
    try {
      await refreshStreamAuth(auth, { storedAuth, ...(requestId ? { requestId } : {}) });
      return undefined;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}
