/**
 * Desktop-secret `{{vars}}` in a Socket.IO connect (#890). The renderer keeps
 * a SecretRef-backed token literal in the URL, namespace, path, query, extra
 * header values and the handshake auth; this substitutes the resolved values
 * just before `io()` and re-checks what the schema could only check on the
 * template. Header names are never substituted (the renderer does not defer
 * them), so the header denylist the schema applied still holds.
 */
import { type SocketIoConnectConfig, socketIoTargetError } from '../ipc/ipc-validators';
import type { SecretSubstitution } from '../security/secret-substitution';

// CR / LF / NUL in a header value would split or truncate the handshake request.
const INVALID_HEADER_VALUE = /[\r\n\0]/;

/**
 * The connect with every secret token substituted. Throws (a message that
 * names a field, never a value) when the result could not be dialed.
 */
export function substituteSocketIoConnect(
  config: SocketIoConnectConfig,
  sub: SecretSubstitution
): SocketIoConnectConfig {
  if (!sub.active) return config;
  const headers = config.extraHeaders
    ? Object.fromEntries(Object.entries(config.extraHeaders).map(([k, v]) => [k, sub.text(v)]))
    : undefined;
  const out: SocketIoConnectConfig = {
    ...config,
    url: sub.text(config.url),
    ...(config.namespace !== undefined ? { namespace: sub.text(config.namespace) } : {}),
    ...(config.path !== undefined ? { path: sub.text(config.path) } : {}),
    ...(config.query ? { query: sub.deep(config.query) } : {}),
    ...(headers ? { extraHeaders: headers } : {}),
    ...(config.auth ? { auth: sub.deep(config.auth) } : {}),
  };
  const error = socketIoTargetError(out);
  if (error) throw new Error(error);
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (INVALID_HEADER_VALUE.test(value))
      throw new Error(`Header "${key}" contains invalid characters`);
  }
  return out;
}
