import type { ProxyRequestBody } from '@shared/protocol/proxy-schema';
import type { AuthConfig, Collection, HttpRequest } from '@/types';

export const TOKEN_URL = 'https://idp.test/token';

let client = 0;

/** Give the next test a client id of its own: issued tokens are remembered for the whole session. */
export function nextClient(): string {
  client += 1;
  return `client-${client}`;
}

/** An almost expired login, as saved. */
export function expiringLogin(
  refreshToken: string,
  over: Partial<NonNullable<AuthConfig['oauth2']>> = {}
): AuthConfig {
  return {
    type: 'oauth2',
    oauth2: {
      accessToken: 'at-0',
      refreshToken,
      clientId: `client-${client}`,
      tokenUrl: TOKEN_URL,
      expiresAt: Date.now() + 5_000,
      ...over,
    },
  };
}

export function httpRequest(id: string, auth: AuthConfig = { type: 'none' }): HttpRequest {
  return {
    id,
    name: id,
    type: 'http',
    method: 'GET',
    url: 'https://api.test/me',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth,
  };
}

export function collectionOf(auth: AuthConfig | undefined, ...requests: HttpRequest[]): Collection {
  return {
    id: 'col',
    name: 'Col',
    ...(auth ? { auth } : {}),
    items: requests.map((request) => ({
      id: `item-${request.id}`,
      name: request.name,
      type: 'request' as const,
      request,
    })),
  };
}

const reply = (status: number, data: unknown) => ({
  status,
  statusText: status === 200 ? 'OK' : 'Refused',
  headers: { 'content-type': 'application/json' },
  data,
  size: 0,
});

/**
 * An app transport with a token endpoint that rotates refresh tokens (`rt-1` to
 * `rt-2` …) and revokes the login when an old one comes back, as Auth0, Okta and
 * Entra do. Every other URL answers 200 and records its Authorization header.
 */
export function rotatingIdp(options: { expiresIn?: number; delayMs?: number } = {}) {
  let generation = 1;
  let revoked = false;
  const state = { tokenRequests: [] as string[], sent: [] as Array<string | undefined> };
  const execute = async (spec: ProxyRequestBody) => {
    if (spec.url !== TOKEN_URL) {
      state.sent.push(spec.headers?.Authorization);
      return reply(200, {});
    }
    const used = new URLSearchParams(spec.data).get('refresh_token') ?? '';
    state.tokenRequests.push(used);
    const valid = !revoked && used === `rt-${generation}`;
    if (valid) generation += 1;
    else revoked = true;
    const issued = generation;
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (!valid) return reply(400, { error: 'invalid_grant' });
    return reply(200, {
      access_token: `at-${issued}`,
      refresh_token: `rt-${issued}`,
      token_type: 'Bearer',
      expires_in: options.expiresIn ?? 3600,
    });
  };
  return { ...state, execute };
}
