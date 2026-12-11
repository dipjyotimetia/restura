/**
 * Main-process auth applier for non-sign-at-wire auth types (basic, bearer,
 * api-key, oauth2). When the renderer's `AuthConfig` carries a `SecretRef`
 * with `kind:'handle'`, the renderer cannot read plaintext and skips applying
 * the Authorization header. The Electron HTTP handler calls this helper to
 * resolve the handle main-side and emit the header/query before dispatching.
 *
 * The remaining types (aws-signature, oauth1, wsse, ntlm, digest) are handled
 * downstream — most by `shared/protocol/auth-signer.ts` (digest by the 401
 * challenge/retry in `shared/protocol/digest-auth.ts`) via the `resolveSecret`
 * option threaded through `executeHttpProxy`, so a digest password handle is
 * resolved here in main at wire time. NTLM runs its connection-bound handshake
 * inside the Electron fetcher (`handlers/ntlm-handshake.ts`). This helper
 * returns nothing for them.
 */

import { encodeBasicCredentials } from '@shared/auth/basic-credentials';
import type { ProtocolAuthConfig } from '@shared/protocol/types';
import { buildWsseHeaderSync } from '@shared/protocol/wsse-header';
import { requireSecretValueMain } from './required-secret';

type AnyAuth = ProtocolAuthConfig & {
  basic?: { username: string; password: unknown };
  bearer?: { token: unknown };
  apiKey?: { key: string; value: unknown; in: 'header' | 'query' };
  oauth2?: { accessToken: unknown; tokenType?: string };
};

export interface AppliedCredentials {
  headers: Record<string, string>;
  params: Record<string, string>;
}

export interface ApplyAuthOptions {
  /**
   * gRPC metadata needs a username for Basic. Everywhere else an empty username
   * with a password is sent as `:password`, the rule the renderer and CLI apply
   * (`shared/protocol/request-spec.ts`).
   */
  basicRequiresUsername?: boolean;
  /**
   * Build WSSE as an `X-WSSE` UsernameToken header (fresh nonce per call). gRPC
   * metadata sets this (#1098); HTTP signs WSSE later in `executeHttpProxy`.
   */
  signWsse?: boolean;
}

/**
 * Build header/query contributions for the non-sign-at-wire auth descriptors.
 * Returns empty collections for `none` and for sign-at-wire types (those are
 * applied later by `applyAuth` inside `executeHttpProxy`).
 */
export function applyNonSignAtWireAuth(
  auth: AnyAuth | undefined,
  options: ApplyAuthOptions = {}
): AppliedCredentials {
  const empty: AppliedCredentials = { headers: {}, params: {} };
  if (!auth || auth.type === 'none') return empty;

  switch (auth.type) {
    case 'bearer': {
      const token = requireSecretValueMain(auth.bearer?.token) ?? '';
      if (!token) return empty;
      return { headers: { Authorization: `Bearer ${token}` }, params: {} };
    }
    case 'basic': {
      const username = auth.basic?.username ?? '';
      const password = requireSecretValueMain(auth.basic?.password) ?? '';
      if (options.basicRequiresUsername ? !username : !username && !password) return empty;
      const credentials = encodeBasicCredentials(`${username}:${password}`);
      return { headers: { Authorization: `Basic ${credentials}` }, params: {} };
    }
    case 'api-key': {
      const key = auth.apiKey?.key ?? '';
      const value = requireSecretValueMain(auth.apiKey?.value) ?? '';
      const where = auth.apiKey?.in ?? 'header';
      if (!key || !value) return empty;
      return where === 'query'
        ? { headers: {}, params: { [key]: value } }
        : { headers: { [key]: value }, params: {} };
    }
    case 'oauth2': {
      const token = requireSecretValueMain(auth.oauth2?.accessToken) ?? '';
      if (!token) return empty;
      const tokenType = auth.oauth2?.tokenType || 'Bearer';
      return { headers: { Authorization: `${tokenType} ${token}` }, params: {} };
    }
    // Sign-at-wire types (and digest's challenge/retry) — caller's
    // `executeHttpProxy(resolveSecret)` handles these; NTLM the Electron fetcher.
    case 'digest':
    case 'oauth1':
    case 'aws-signature':
    case 'ntlm':
      return empty;
    case 'wsse': {
      const username = auth.wsse?.username ?? '';
      if (!options.signWsse || !username) return empty;
      const header = buildWsseHeaderSync({
        username,
        password: requireSecretValueMain(auth.wsse?.password) ?? '',
        ...(auth.wsse?.passwordType ? { passwordType: auth.wsse.passwordType } : {}),
      });
      return { headers: { 'X-WSSE': header }, params: {} };
    }
    default: {
      // Compile-time exhaustiveness: a new ProtocolAuthConfig type must be
      // classified above. At runtime an unknown type still contributes nothing.
      const _exhaustive: never = auth.type;
      void _exhaustive;
      return empty;
    }
  }
}
