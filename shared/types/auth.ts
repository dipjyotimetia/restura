import type { ProtocolAuthConfig, ProtocolAuthType } from '@shared/protocol/types';
import type { SecretValue } from '../secrets/secret-ref';

/**
 * Same union the protocol core signs with. Alias, not a second copy:
 * `tests/auth-config-parity.test.ts` still checks it against the Zod schema.
 */
export type AuthType = ProtocolAuthType;

// Authentication Configuration
// Sensitive credential fields use `SecretValue` (string | SecretRef) per ADR-0007.
// Inline shapes mirror legacy plaintext; handle shapes are desktop-only and
// resolved main-process-side at the wire boundary.
//
// Sign-at-wire shapes (aws-signature, oauth1, ntlm, wsse, digest) live once on
// `ProtocolAuthConfig`. This interface adds the shapes the renderer applies
// before the request reaches the proxy.
export interface AuthConfig extends ProtocolAuthConfig {
  /**
   * Only with type `none`. `false`: send no auth, whatever the folders above
   * have. `true`: the user chose to inherit, over an imported "No Auth" or
   * unsupported auth. Absent: inherit, unless the import marked the item.
   */
  inherit?: boolean;
  basic?: {
    username: string;
    password: SecretValue;
  };
  bearer?: {
    token: SecretValue;
  };
  apiKey?: {
    key: string;
    value: SecretValue;
    in: 'header' | 'query';
  };
  oauth2?: {
    accessToken: SecretValue;
    tokenType?: string;
    refreshToken?: SecretValue;
    expiresAt?: number;
    scopes?: string[];
    // Flow configuration
    grantType?: 'authorization_code' | 'client_credentials' | 'password' | 'device_code';
    clientId?: string;
    clientSecret?: SecretValue;
    /**
     * How a token request carries the client id and secret (RFC 6749 §2.3.1): in
     * the body (the default) or in an HTTP Basic header.
     */
    clientAuthentication?: 'body' | 'basic';
    authorizationUrl?: string;
    tokenUrl?: string;
    /** RFC 8628 device authorization endpoint — required for device_code grant */
    deviceAuthorizationUrl?: string;
    scope?: string;
    redirectUri?: string;
    /**
     * MCP OAuth (#856): the authorization server issuer a static client is
     * registered with. Required with a client secret so the secret is only
     * ever sent to that AS.
     */
    issuer?: string;
    // Password grant only
    username?: string;
    password?: SecretValue;
  };
}
