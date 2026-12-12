import { signAtWireAuthLabel } from './sign-at-wire-auth';

/**
 * User-facing refusal for auth a WebSocket handshake can't carry, or undefined
 * when it can (#894). An upgrade request has no body to sign and no challenge
 * round-trip, so sign-at-wire auth (the shared list, also refused for SSE) would
 * go out unauthenticated: every WebSocket path, app and CLI, refuses instead.
 */
export function websocketUnsupportedAuthError(
  auth: { type: string } | undefined
): string | undefined {
  const label = signAtWireAuthLabel(auth?.type as Parameters<typeof signAtWireAuthLabel>[0]);
  if (!label) return undefined;
  return `${label} auth can't be applied to WebSocket connections, so the connection was not opened. Use Bearer, Basic, API key or OAuth 2.0 auth instead.`;
}
