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

/** What Insomnia stores to send a token with no prefix at all. */
const NO_PREFIX = 'NO_PREFIX';

/**
 * Restura's bearer auth always says "Bearer". A token with another prefix goes in as
 * the same `Authorization` header: OAuth 2.0 with that token type, or, with no prefix,
 * an API key of that name.
 */
function bearerAuth(token: string, prefix: string): AuthConfig {
  if (prefix === 'Bearer') return { type: 'bearer', bearer: { token } };
  if (prefix === NO_PREFIX) {
    return { type: 'api-key', apiKey: { key: 'Authorization', value: token, in: 'header' } };
  }
  return { type: 'oauth2', oauth2: { accessToken: token, tokenType: prefix } };
}

const OAUTH1_METHODS = ['HMAC-SHA1', 'HMAC-SHA256', 'PLAINTEXT'] as const;

function convertOAuth1(
  auth: Record<string, unknown>,
  requestName: string,
  warnings: ImportWarning[]
): AuthConfig {
  const method = getAuthString(auth, 'signatureMethod');
  const signatureMethod = OAUTH1_METHODS.find((known) => known === method);
  if (method && !signatureMethod) {
    warnings.push({ kind: 'unsupported-auth', authType: `oauth1 (${method})`, requestName });
    return { type: 'none' };
  }
  const optional = {
    accessToken: getAuthString(auth, 'tokenKey'),
    accessTokenSecret: getAuthString(auth, 'tokenSecret'),
    realm: getAuthString(auth, 'realm'),
    nonce: getAuthString(auth, 'nonce'),
    timestamp: getAuthString(auth, 'timestamp'),
    signatureMethod,
  };
  return {
    type: 'oauth1',
    oauth1: {
      consumerKey: getAuthString(auth, 'consumerKey') ?? '',
      consumerSecret: getAuthString(auth, 'consumerSecret') ?? '',
      ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    },
  };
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
      return bearerAuth(
        getAuthString(auth, 'token') ?? '',
        getAuthString(auth, 'prefix')?.trim() || 'Bearer'
      );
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
      const prefix = getAuthString(auth, 'tokenPrefix')?.trim();
      if (prefix === NO_PREFIX) {
        warnings.push({
          kind: 'unmodelled-construct',
          construct: 'insomnia-token-prefix',
          requestName,
          detail: 'Insomnia sends this OAuth 2.0 token without a prefix; Restura sends "Bearer"',
        });
      } else if (prefix && prefix !== 'Bearer') oauth2.tokenType = prefix;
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
    case 'ntlm':
      return {
        type: 'ntlm',
        ntlm: {
          username: getAuthString(auth, 'username') ?? '',
          password: getAuthString(auth, 'password') ?? '',
        },
      };
    case 'iam': {
      const sessionToken = getAuthString(auth, 'sessionToken');
      return {
        type: 'aws-signature',
        awsSignature: {
          accessKey: getAuthString(auth, 'accessKeyId') ?? '',
          secretKey: getAuthString(auth, 'secretAccessKey') ?? '',
          region: getAuthString(auth, 'region') ?? 'us-east-1',
          service: getAuthString(auth, 'service') ?? 'execute-api',
          ...(sessionToken ? { sessionToken } : {}),
        },
      };
    }
    case 'oauth1':
      return convertOAuth1(auth, requestName, warnings);
    default:
      // Unsupported auth (hawk, asap, netrc, …) — surface as a warning
      // rather than silently dropping it.
      warnings.push({ kind: 'unsupported-auth', authType: auth.type, requestName });
      return { type: 'none' };
  }
}
