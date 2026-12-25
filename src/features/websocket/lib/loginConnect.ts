import { savedItemRequestId } from '@/features/auth/lib/savedItemRequestId';
import { expiringLogin, type LoginRefresh } from '@/lib/shared/connectLogin';
import {
  type ConnectResult,
  createConnectScope,
  resolveWebSocketConnect,
  type WebSocketConnectSpec,
} from '@/lib/shared/connectSpec';
import type { ConnectArgs } from './websocketManager';

type Connection = Parameters<typeof resolveWebSocketConnect>[0];

function toConnectArgs(spec: WebSocketConnectSpec): Omit<ConnectArgs, 'renew'> {
  const { url, displayUrl, headers, protocols, mainSideAuth, secretVariables } = spec;
  return {
    url,
    displayUrl,
    protocols,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    auth: mainSideAuth,
    secretVariables,
  };
}

/**
 * What a WebSocket connect sends: `refresh`, when present, renews its OAuth 2.0
 * login and goes first; the args renew it again before a reconnect.
 */
export function webSocketLogin(connection: Connection): {
  refresh: LoginRefresh | undefined;
  resolve: () => ConnectResult<{ spec: WebSocketConnectSpec; args: ConnectArgs }>;
} {
  // Pinned now: another tab may be active once a token refresh is done.
  const scope = createConnectScope();
  const refreshNow = () =>
    expiringLogin(
      { requestId: savedItemRequestId(connection.savedRequestId), auth: connection.auth },
      scope
    );
  const renew = async () => {
    const refresh = refreshNow();
    if (!refresh || (await refresh())) return undefined;
    const next = resolveWebSocketConnect(connection, scope);
    return next.ok ? toConnectArgs(next) : undefined;
  };
  return {
    refresh: refreshNow(),
    resolve: () => {
      const spec = resolveWebSocketConnect(connection, scope);
      return spec.ok ? { ok: true, spec, args: { ...toConnectArgs(spec), renew } } : spec;
    },
  };
}
