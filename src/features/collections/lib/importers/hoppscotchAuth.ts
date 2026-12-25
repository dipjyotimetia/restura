/** Hoppscotch request / collection auth to Restura's. */

import { z } from 'zod';
import type { AuthConfig } from '@/types';
import type { ImportWarning } from './types';

const hoppAuth = z
  .object({
    authType: z.string().optional(),
    authActive: z.boolean().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    token: z.string().optional(),
    key: z.string().optional(),
    value: z.string().optional(),
    addTo: z.string().optional(),
    grantType: z.string().optional(),
    clientID: z.string().optional(),
    clientSecret: z.string().optional(),
    authURL: z.string().optional(),
    accessTokenURL: z.string().optional(),
    scope: z.string().optional(),
    accessKey: z.string().optional(),
    secretKey: z.string().optional(),
    region: z.string().optional(),
    serviceName: z.string().optional(),
    serviceToken: z.string().optional(),
    // Hoppscotch REST v5+ nests every OAuth 2 setting here; older exports
    // used the flat fields above.
    grantTypeInfo: z
      .object({
        grantType: z.string().optional(),
        authEndpoint: z.string().optional(),
        tokenEndpoint: z.string().optional(),
        clientID: z.string().optional(),
        clientSecret: z.string().optional(),
        clientAuthentication: z.string().optional(),
        scopes: z.string().optional(),
        token: z.string().optional(),
        username: z.string().optional(),
        password: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export function hoppAuthToInternal(
  rawAuth: Record<string, unknown> | undefined,
  name: string,
  warnings: ImportWarning[]
): AuthConfig {
  if (!rawAuth) return { type: 'none' };
  const parsed = hoppAuth.safeParse(rawAuth);
  if (!parsed.success) {
    warnings.push({
      kind: 'unsupported-auth',
      authType: String(rawAuth.authType ?? 'unknown'),
      requestName: name,
    });
    return { type: 'none' };
  }
  const auth = parsed.data;
  if (auth.authType === 'none' || auth.authType === 'inherit' || auth.authActive === false)
    return { type: 'none' };
  switch (auth.authType) {
    case 'basic':
      return {
        type: 'basic',
        basic: { username: auth.username ?? '', password: auth.password ?? '' },
      };
    case 'bearer':
      return { type: 'bearer', bearer: { token: auth.token ?? '' } };
    case 'api-key':
      return {
        type: 'api-key',
        apiKey: {
          key: auth.key ?? '',
          value: auth.value ?? '',
          in: auth.addTo === 'QUERY_PARAMS' ? 'query' : 'header',
        },
      };
    case 'oauth-2':
      return { type: 'oauth2', oauth2: hoppOAuth2ToInternal(auth) };
    case 'aws-signature':
      return {
        type: 'aws-signature',
        awsSignature: {
          accessKey: auth.accessKey ?? '',
          secretKey: auth.secretKey ?? '',
          // Hoppscotch's name for the session token.
          ...(auth.serviceToken ? { sessionToken: auth.serviceToken } : {}),
          region: auth.region ?? 'us-east-1',
          service: auth.serviceName ?? 'execute-api',
        },
      };
    case 'digest':
      return {
        type: 'digest',
        digest: { username: auth.username ?? '', password: auth.password ?? '' },
      };
    default:
      warnings.push({
        kind: 'unsupported-auth',
        authType: String(auth.authType ?? 'unknown'),
        requestName: name,
      });
      return { type: 'none' };
  }
}

/**
 * OAuth 2 settings live under `grantTypeInfo` in current exports (flat fields
 * in older ones). Hoppscotch names the token endpoint `authEndpoint` for the
 * client-credentials and password grants; only the authorization-code grant
 * has a separate `tokenEndpoint`.
 */
function hoppOAuth2ToInternal(auth: z.infer<typeof hoppAuth>): NonNullable<AuthConfig['oauth2']> {
  const info = auth.grantTypeInfo ?? {};
  const grantName = info.grantType ?? auth.grantType;
  const grant = grantName ? mapHoppGrant(grantName) : undefined;
  const authEndpointIsTokenUrl = grant === 'client_credentials' || grant === 'password';
  const authorizationUrl = authEndpointIsTokenUrl
    ? auth.authURL
    : (info.authEndpoint ?? auth.authURL);
  const tokenUrl =
    info.tokenEndpoint ??
    (authEndpointIsTokenUrl ? info.authEndpoint : undefined) ??
    auth.accessTokenURL;
  const clientId = info.clientID ?? auth.clientID;
  const clientSecret = info.clientSecret ?? auth.clientSecret;
  const scope = info.scopes ?? auth.scope;
  return {
    accessToken: info.token || auth.token || '',
    ...(grant ? { grantType: grant } : {}),
    ...(clientId ? { clientId } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(info.clientAuthentication === 'AS_BASIC_AUTH_HEADERS'
      ? { clientAuthentication: 'basic' as const }
      : {}),
    ...(authorizationUrl ? { authorizationUrl } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(scope ? { scope } : {}),
    ...(grant === 'password' && info.username ? { username: info.username } : {}),
    ...(grant === 'password' && info.password ? { password: info.password } : {}),
  };
}

function mapHoppGrant(
  g: string
): 'authorization_code' | 'client_credentials' | 'password' | 'device_code' | undefined {
  switch (g) {
    case 'AUTHORIZATION_CODE':
      return 'authorization_code';
    case 'CLIENT_CREDENTIALS':
      return 'client_credentials';
    case 'PASSWORD':
      return 'password';
    default:
      return undefined;
  }
}
