/** Restura auth as the blocks of a Bruno `.bru` file. */

import { isNoAuth } from '@shared/auth/inheritance';
import { postmanGuardMarkers } from '@shared/collections/postman/auth-guard';
import type { SecretValue } from '@shared/secrets/secret-ref';
import type { AuthConfig, CollectionItem } from '@/types';

/**
 * Bruno's `.bru` format is text-only — renders handles as `{{handle:<label>}}`
 * placeholders so the export carries a reference without leaking plaintext.
 */
function brunoSecretValue(value: SecretValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value.kind === 'inline') return value.value;
  if (value.kind === 'external')
    return `{{external:${value.provider}:${value.profileId}:${value.secretId}${value.selector ? `:${value.selector}` : ''}}}`;
  return `{{handle:${value.label ?? value.id}}}`;
}

export interface BrunoAuthBlock {
  blocks: Record<string, unknown>;
  discriminator: string;
}

/**
 * How a node without auth of its own is written. Restura's `none` inherits, Bruno's
 * sends nothing, so below a configured ancestor it must say `inherit`, unless the
 * node came from a tool where it was deliberately (or unsupportedly) without one.
 */
export function unsetAuthToBruno(item: CollectionItem, inherits: boolean): BrunoAuthBlock | null {
  if (!inherits) return null;
  const sendsNone = isNoAuth(item) || postmanGuardMarkers(item) !== undefined;
  return { blocks: {}, discriminator: sendsNone ? 'none' : 'inherit' };
}

export function authToBruno(auth: AuthConfig, strict: boolean): BrunoAuthBlock | null {
  switch (auth.type) {
    case 'none':
      return null;
    case 'basic':
      return {
        blocks: {
          basic: {
            username: auth.basic?.username ?? '',
            password: brunoSecretValue(auth.basic?.password),
          },
        },
        discriminator: 'basic',
      };
    case 'bearer':
      return {
        blocks: { bearer: { token: brunoSecretValue(auth.bearer?.token) } },
        discriminator: 'bearer',
      };
    case 'api-key':
      return {
        blocks: {
          apikey: {
            key: auth.apiKey?.key ?? '',
            value: brunoSecretValue(auth.apiKey?.value),
            placement: auth.apiKey?.in === 'query' ? 'queryparams' : 'header',
          },
        },
        discriminator: 'apikey',
      };
    case 'aws-signature': {
      const sessionToken = brunoSecretValue(auth.awsSignature?.sessionToken);
      return {
        blocks: {
          awsv4: {
            accessKeyId: auth.awsSignature?.accessKey ?? '',
            secretAccessKey: brunoSecretValue(auth.awsSignature?.secretKey),
            ...(sessionToken ? { sessionToken } : {}),
            region: auth.awsSignature?.region ?? '',
            service: auth.awsSignature?.service ?? '',
          },
        },
        discriminator: 'awsv4',
      };
    }
    case 'digest':
      return {
        blocks: {
          digest: {
            username: auth.digest?.username ?? '',
            password: brunoSecretValue(auth.digest?.password),
          },
        },
        discriminator: 'digest',
      };
    case 'oauth2': {
      const o = auth.oauth2;
      const accessToken = brunoSecretValue(o?.accessToken);
      const clientSecret = brunoSecretValue(o?.clientSecret);
      const password = brunoSecretValue(o?.password);
      // Bruno writes no `auth:oauth2` block without a grant type it has, which would
      // drop the token. It is sent as a bearer token, so it is exported as one.
      if ((!o?.grantType || o.grantType === 'device_code') && accessToken) {
        return { blocks: { bearer: { token: accessToken } }, discriminator: 'bearer' };
      }
      return {
        blocks: {
          oauth2: {
            ...(o?.grantType ? { grantType: o.grantType } : {}),
            ...(accessToken ? { accessToken } : {}),
            ...(o?.tokenType ? { tokenPlacement: 'header', tokenHeaderPrefix: o.tokenType } : {}),
            ...(o?.clientId ? { clientId: o.clientId } : {}),
            ...(clientSecret ? { clientSecret } : {}),
            ...(o?.clientAuthentication === 'basic'
              ? { credentialsPlacement: 'basic_auth_header' }
              : {}),
            ...(o?.redirectUri ? { callbackUrl: o.redirectUri } : {}),
            ...(o?.authorizationUrl ? { authorizationUrl: o.authorizationUrl } : {}),
            ...(o?.tokenUrl ? { accessTokenUrl: o.tokenUrl } : {}),
            ...(o?.scope ? { scope: o.scope } : {}),
            ...(o?.username ? { username: o.username } : {}),
            ...(password ? { password } : {}),
          },
        },
        discriminator: 'oauth2',
      };
    }
    case 'oauth1': {
      const o = auth.oauth1 ?? { consumerKey: '', consumerSecret: '' };
      const accessToken = brunoSecretValue(o.accessToken);
      const accessTokenSecret = brunoSecretValue(o.accessTokenSecret);
      return {
        blocks: {
          oauth1: {
            consumerKey: o.consumerKey ?? '',
            consumerSecret: brunoSecretValue(o.consumerSecret),
            ...(accessToken ? { accessToken } : {}),
            ...(accessTokenSecret ? { accessTokenSecret } : {}),
            ...(o.signatureMethod ? { signatureMethod: o.signatureMethod } : {}),
            ...(o.realm ? { realm: o.realm } : {}),
          },
        },
        discriminator: 'oauth1',
      };
    }
    case 'ntlm':
      return {
        blocks: {
          ntlm: {
            username: auth.ntlm?.username ?? '',
            password: brunoSecretValue(auth.ntlm?.password),
            ...(auth.ntlm?.domain ? { domain: auth.ntlm.domain } : {}),
            ...(auth.ntlm?.workstation ? { workstation: auth.ntlm.workstation } : {}),
          },
        },
        discriminator: 'ntlm',
      };
    case 'wsse':
      return {
        blocks: {
          wsse: {
            username: auth.wsse?.username ?? '',
            password: brunoSecretValue(auth.wsse?.password),
          },
        },
        discriminator: 'wsse',
      };
    default: {
      if (strict) {
        throw new Error(
          `Bruno export does not support auth type '${(auth as { type: string }).type}'`
        );
      }
      return null;
    }
  }
}
