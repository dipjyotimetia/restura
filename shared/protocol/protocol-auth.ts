import type { SecretValue } from '../secrets/secret-ref';
import type { AuthConfig } from '../types';
import type { CredentialHost } from './request-spec';
import type { ProtocolAuthConfig, ProtocolAuthType } from './types';

/**
 * Project an `AuthConfig` into the `ProtocolAuthConfig` the shared HTTP proxy
 * expects. Wire-signed schemes carry their config. Header/query schemes (basic,
 * bearer, api-key, oauth2) are already in the headers or the query, so they
 * go as the bare type: the shared core's `applyAuth` adds nothing for them, but
 * it still sees that auth is configured and so never turns `user:pass@` in the
 * URL into `Authorization: Basic` — as for the app, which always sends
 * `spec.auth` for any configured type. Undefined only for no auth / `none`.
 */
export function toProtocolAuthConfig(
  auth: AuthConfig | undefined,
  readSecret: CredentialHost['readSecret']
): ProtocolAuthConfig | undefined {
  const secretText = (value: SecretValue): string => {
    const text = readSecret(value);
    return typeof text === 'string' ? text : '';
  };
  if (!auth || auth.type === 'none') return undefined;
  const wireTypes: ProtocolAuthType[] = ['aws-signature', 'oauth1', 'ntlm', 'wsse', 'digest'];
  if (!wireTypes.includes(auth.type as ProtocolAuthType)) return { type: auth.type };
  const out: ProtocolAuthConfig = { type: auth.type as ProtocolAuthType };
  if (auth.awsSignature) {
    out.awsSignature = {
      accessKey: auth.awsSignature.accessKey,
      secretKey: secretText(auth.awsSignature.secretKey),
      region: auth.awsSignature.region,
      service: auth.awsSignature.service,
      ...(auth.awsSignature.sessionToken !== undefined
        ? { sessionToken: secretText(auth.awsSignature.sessionToken) }
        : {}),
    };
  }
  if (auth.oauth1) {
    out.oauth1 = {
      consumerKey: auth.oauth1.consumerKey,
      consumerSecret: secretText(auth.oauth1.consumerSecret),
      ...(auth.oauth1.accessToken !== undefined
        ? { accessToken: secretText(auth.oauth1.accessToken) }
        : {}),
      ...(auth.oauth1.accessTokenSecret !== undefined
        ? { accessTokenSecret: secretText(auth.oauth1.accessTokenSecret) }
        : {}),
      ...(auth.oauth1.signatureMethod ? { signatureMethod: auth.oauth1.signatureMethod } : {}),
      ...(auth.oauth1.realm ? { realm: auth.oauth1.realm } : {}),
      ...(auth.oauth1.nonce ? { nonce: auth.oauth1.nonce } : {}),
      ...(auth.oauth1.timestamp ? { timestamp: auth.oauth1.timestamp } : {}),
      ...(auth.oauth1.addParamsToBody !== undefined
        ? { addParamsToBody: auth.oauth1.addParamsToBody }
        : {}),
    };
  }
  if (auth.ntlm) {
    out.ntlm = {
      username: auth.ntlm.username,
      password: secretText(auth.ntlm.password),
      ...(auth.ntlm.domain ? { domain: auth.ntlm.domain } : {}),
      ...(auth.ntlm.workstation ? { workstation: auth.ntlm.workstation } : {}),
    };
  }
  if (auth.digest) {
    out.digest = {
      username: auth.digest.username,
      password: secretText(auth.digest.password),
    };
  }
  if (auth.wsse) {
    out.wsse = {
      username: auth.wsse.username,
      password: secretText(auth.wsse.password),
      ...(auth.wsse.passwordType ? { passwordType: auth.wsse.passwordType } : {}),
    };
  }
  return out;
}
