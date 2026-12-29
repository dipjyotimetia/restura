import { describe, expect, it } from 'vitest';
import { authToInternal } from '../../../../shared/opencollection/auth-to-internal';
import type { LoadedRequest } from '../collectionLoader';
import { resolveOAuth2Token } from '../executors/auth';
import { unavailableVariableRefusal } from '../executors/variable-guard';

/** The OAuth 2.0 block of an OpenCollection file, as `restura run` uses it. */
const imported = (block: object) =>
  authToInternal({
    type: 'oauth2',
    tokenUrl: 'https://idp.test/token',
    clientId: 'id',
    ...block,
  });

function tokenEndpoint() {
  const bodies: string[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return Response.json({ access_token: 'NEW', token_type: 'Bearer', expires_in: 3600 });
  }) as typeof globalThis.fetch;
  return { bodies, opts: { fetch } };
}

describe('OAuth 2.0 settings of an OpenCollection file', () => {
  it('refreshes an expired token', async () => {
    const { bodies, opts } = tokenEndpoint();
    const auth = imported({ accessToken: 'OLD', refreshToken: 'RT', expiresAt: 1 });
    expect((await resolveOAuth2Token(auth, opts))?.oauth2?.accessToken).toBe('NEW');
    expect(bodies[0]).toContain('grant_type=refresh_token');
  });

  it.each([
    { grantType: 'password' },
    { grantType: 'device_code' },
    { flow: 'authorization_code' },
  ])('refuses %j without a token', async (block) => {
    const { bodies, opts } = tokenEndpoint();
    await expect(resolveOAuth2Token(imported(block), opts)).rejects.toThrow(/no access token/);
    expect(bodies).toHaveLength(0);
  });

  it('gets a token for a schema-shaped client credentials flow', async () => {
    const { bodies, opts } = tokenEndpoint();
    const auth = imported({ flow: 'client_credentials' });
    expect((await resolveOAuth2Token(auth, opts))?.oauth2?.accessToken).toBe('NEW');
    expect(bodies[0]).toContain('grant_type=client_credentials');
  });

  it('is not blocked by a variable in a setting that is not sent', () => {
    const refusal = (block: object) =>
      unavailableVariableRefusal(
        {
          request: { type: 'http', url: 'https://a.test', auth: imported(block) },
          secretVariableNames: ['p'],
        } as unknown as LoadedRequest,
        { token: 'T' }
      );
    const token = { accessToken: '{{token}}' };
    expect(refusal({ ...token, password: '{{p}}', redirectUri: '{{p}}' })).toBeUndefined();
    expect(refusal({ ...token, refreshToken: '{{handle:x}}', expiresAt: 1 })).toBeUndefined();
    expect(refusal({ ...token, clientSecret: '{{handle:x}}' })).toBeDefined();
  });
});
