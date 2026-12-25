import { NO_AUTH } from '../auth/inheritance';
import type { AuthConfig } from '../types';
import { withTextScalars } from './spec-body';
import { unsupportedOcAuth } from './unset-auth';

/**
 * OpenCollection auth block → internal `AuthConfig` (import side). Inverse of
 * `authFromInternal`. No block and `inherit` both mean "inherit" and read as a
 * plain `none`; what an explicit `type: none` block means is in `unset-auth.ts`.
 */
export function authToInternal(auth: unknown): AuthConfig {
  if (typeof auth !== 'object' || !auth) return { type: 'none' };
  const a = withTextScalars(auth);
  const type = a.type as string | undefined;
  if (!type) return { type: 'none' };

  switch (type) {
    case 'none':
      return unsupportedOcAuth(auth) ? { type: 'none' } : { ...NO_AUTH };
    case 'basic':
      return {
        type: 'basic',
        basic: {
          username: (a.username as string) ?? '',
          password: (a.password as string) ?? '',
        },
      };
    case 'bearer':
      return { type: 'bearer', bearer: { token: (a.token as string) ?? '' } };
    case 'apikey':
      return {
        type: 'api-key',
        apiKey: {
          key: (a.key as string) ?? '',
          value: (a.value as string) ?? '',
          in: (a.placement as 'header' | 'query') ?? 'header',
        },
      };
    case 'awsv4':
      return {
        type: 'aws-signature',
        awsSignature: {
          accessKey: (a.accessKeyId as string) ?? '',
          secretKey: (a.secretAccessKey as string) ?? '',
          region: (a.region as string) ?? '',
          service: (a.service as string) ?? '',
          ...(a.sessionToken ? { sessionToken: a.sessionToken as string } : {}),
        },
      };
    case 'digest':
      return {
        type: 'digest',
        digest: {
          username: (a.username as string) ?? '',
          password: (a.password as string) ?? '',
        },
      };
    case 'oauth2':
      return {
        type: 'oauth2',
        oauth2: {
          accessToken: (a.accessToken as string) ?? '',
          ...(typeof a.tokenType === 'string' ? { tokenType: a.tokenType } : {}),
          ...(typeof a.clientId === 'string' ? { clientId: a.clientId } : {}),
          ...(typeof a.clientSecret === 'string' ? { clientSecret: a.clientSecret } : {}),
          ...(a.clientAuthentication === 'basic' || a.clientAuthentication === 'body'
            ? { clientAuthentication: a.clientAuthentication }
            : {}),
          ...(typeof a.tokenUrl === 'string' ? { tokenUrl: a.tokenUrl } : {}),
          ...(typeof a.authorizationUrl === 'string'
            ? { authorizationUrl: a.authorizationUrl }
            : {}),
          ...(typeof a.scope === 'string' ? { scope: a.scope } : {}),
        },
      };
    // OAuth1 / NTLM / WSSE: only schema fields are read here. The Restura-only
    // knobs (`addParamsToBody`, `workstation`, `passwordType`) arrive via the
    // `x-restura-auth` extension, applied by ocToInternal (auth-extension.ts).
    case 'oauth1': {
      const oauth1: NonNullable<AuthConfig['oauth1']> = {
        consumerKey: str(a.consumerKey),
        consumerSecret: str(a.consumerSecret),
      };
      if (typeof a.accessToken === 'string') oauth1.accessToken = a.accessToken;
      if (typeof a.accessTokenSecret === 'string') oauth1.accessTokenSecret = a.accessTokenSecret;
      // Only the signature methods Restura can sign with; RSA-*/HMAC-SHA512
      // fall back to the signer default and survive verbatim via `_oc`.
      if (isOAuth1SignatureMethod(a.signatureMethod)) oauth1.signatureMethod = a.signatureMethod;
      if (typeof a.realm === 'string') oauth1.realm = a.realm;
      if (typeof a.nonce === 'string') oauth1.nonce = a.nonce;
      if (typeof a.timestamp === 'string') oauth1.timestamp = a.timestamp;
      return { type: 'oauth1', oauth1 };
    }
    case 'ntlm': {
      const ntlm: NonNullable<AuthConfig['ntlm']> = {
        username: str(a.username),
        password: str(a.password),
      };
      if (typeof a.domain === 'string') ntlm.domain = a.domain;
      return { type: 'ntlm', ntlm };
    }
    case 'wsse':
      return { type: 'wsse', wsse: { username: str(a.username), password: str(a.password) } };
    default:
      // Unknown / future auth types. Return 'none'; the _oc bag preserves the
      // original auth for byte-stable roundtrip, and `markUnsupportedOcAuth`
      // keeps an ancestor's credential from taking its place.
      return { type: 'none' };
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

const OAUTH1_SIGNATURE_METHODS = new Set(['HMAC-SHA1', 'HMAC-SHA256', 'PLAINTEXT']);

function isOAuth1SignatureMethod(
  v: unknown
): v is NonNullable<NonNullable<AuthConfig['oauth1']>['signatureMethod']> {
  return typeof v === 'string' && OAUTH1_SIGNATURE_METHODS.has(v);
}
