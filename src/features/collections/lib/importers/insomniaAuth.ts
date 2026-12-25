import type { AuthConfig } from '@/types';
import type { ImportWarning } from './types';

/**
 * Pull a string field out of Insomnia's free-form authentication object.
 * Insomnia stores everything as `[key: string]: unknown` so we narrow here.
 */
function getAuthString(auth: Record<string, unknown>, key: string): string | undefined {
  const v = auth[key];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/**
 * Map an Insomnia OAuth2 `grantType` to our internal enum. Insomnia's
 * `implicit` / `refresh_token` aren't modeled here — return undefined and let
 * the runtime fall back to the default rather than passing an out-of-enum value
 * through, which would fail collectionSchema validation and sink the whole import.
 */
function mapInsomniaGrantType(
  g: string | undefined
): NonNullable<AuthConfig['oauth2']>['grantType'] {
  switch (g) {
    case 'authorization_code':
      return 'authorization_code';
    case 'client_credentials':
      return 'client_credentials';
    case 'password':
      return 'password';
    default:
      return undefined;
  }
}

export function convertInsomniaAuth(
  auth:
    | {
        type?: string;
        [key: string]: unknown;
      }
    | undefined,
  requestName: string,
  warnings: ImportWarning[]
): AuthConfig {
  // Insomnia's "Enabled" toggle off: the scheme is configured but not sent.
  if (!auth?.type || auth.disabled === true) return { type: 'none' };

  switch (auth.type) {
    case 'none':
      // Explicit no-auth (our own exporter and some Insomnia versions emit
      // this) — not an unsupported scheme, so no warning.
      return { type: 'none' };
    case 'basic':
      return {
        type: 'basic',
        basic: {
          username: getAuthString(auth, 'username') ?? '',
          password: getAuthString(auth, 'password') ?? '',
        },
      };
    case 'bearer':
      return {
        type: 'bearer',
        bearer: { token: getAuthString(auth, 'token') ?? '' },
      };
    case 'apikey':
      return {
        type: 'api-key',
        apiKey: {
          key: getAuthString(auth, 'key') ?? '',
          value: getAuthString(auth, 'value') ?? '',
          in: getAuthString(auth, 'addTo') === 'queryParams' ? 'query' : 'header',
        },
      };
    case 'oauth2': {
      // Preserve every documented OAuth2 flow field so users don't have to
      // re-enter the entire flow configuration after import.
      const oauth2: NonNullable<AuthConfig['oauth2']> = {
        accessToken: getAuthString(auth, 'accessToken') ?? '',
      };
      const grantType = mapInsomniaGrantType(getAuthString(auth, 'grantType'));
      if (grantType) oauth2.grantType = grantType;
      const clientId = getAuthString(auth, 'clientId');
      if (clientId) oauth2.clientId = clientId;
      const clientSecret = getAuthString(auth, 'clientSecret');
      if (clientSecret) oauth2.clientSecret = clientSecret;
      if (auth.credentialsInBody === false) oauth2.clientAuthentication = 'basic';
      const tokenUrl = getAuthString(auth, 'accessTokenUrl') ?? getAuthString(auth, 'tokenUrl');
      if (tokenUrl) oauth2.tokenUrl = tokenUrl;
      const authorizationUrl = getAuthString(auth, 'authorizationUrl');
      if (authorizationUrl) oauth2.authorizationUrl = authorizationUrl;
      const scope = getAuthString(auth, 'scope');
      if (scope) oauth2.scope = scope;
      const redirectUri = getAuthString(auth, 'redirectUri') ?? getAuthString(auth, 'redirectUrl');
      if (redirectUri) oauth2.redirectUri = redirectUri;
      // Password grant only
      const username = getAuthString(auth, 'username');
      if (username) oauth2.username = username;
      const password = getAuthString(auth, 'password');
      if (password) oauth2.password = password;
      return { type: 'oauth2', oauth2 };
    }
    case 'digest':
      return {
        type: 'digest',
        digest: {
          username: getAuthString(auth, 'username') ?? '',
          password: getAuthString(auth, 'password') ?? '',
        },
      };
    default:
      // Unsupported auth (oauth1, ntlm, awsv4, hawk, …) — surface as a warning
      // rather than silently dropping it.
      warnings.push({ kind: 'unsupported-auth', authType: auth.type, requestName });
      return { type: 'none' };
  }
}
