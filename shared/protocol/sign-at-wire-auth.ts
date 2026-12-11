import type { AuthType } from '../types/auth';
import { AUTH_TYPE_INFO } from './auth-capabilities';

/**
 * Auth that exists only as a wire signature or a challenge round-trip (no
 * static header to precompute). A bare streaming GET (SSE) or a WebSocket
 * upgrade (GraphQL subscriptions) signs nothing, so every such path — app and
 * CLI — refuses these instead of connecting unauthenticated. Derived from the
 * auth capability table (`auth-capabilities.ts`), so a new sign-at-wire type is
 * refused everywhere at once.
 */
export const SIGN_AT_WIRE_AUTH_LABELS: Readonly<Partial<Record<AuthType, string>>> =
  Object.fromEntries(
    (Object.keys(AUTH_TYPE_INFO) as AuthType[])
      .filter((type) => AUTH_TYPE_INFO[type].signAtWire)
      .map((type) => [type, AUTH_TYPE_INFO[type].label])
  );

/** The user-facing label of a sign-at-wire auth type, or undefined when a header suffices. */
export function signAtWireAuthLabel(type: AuthType | undefined): string | undefined {
  return type ? SIGN_AT_WIRE_AUTH_LABELS[type] : undefined;
}
