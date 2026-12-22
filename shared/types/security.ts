import type { SecretValue } from '../secrets/secret-ref';

// Certificate Configuration
export interface ClientCert {
  format: 'pfx' | 'pem';
  // Private material (`pfx` bundles the key). Plaintext in renderer memory —
  // not yet a SecretRef (ADR-0007 gap). Held and persisted only on desktop,
  // where the settings record is encrypted at rest (safeStorage-wrapped key);
  // web/self-host never accept or persist it (see `http.mtls` capability).
  pfx?: string; // base64-encoded .p12/.pfx content
  cert?: string; // PEM certificate string (public)
  key?: string; // PEM private key string
  // SecretValue per ADR-0007: plain string (legacy/inline) or a keychain
  // handle resolved in the Electron main process at wire-signing time.
  passphrase?: SecretValue;
}

export interface CaCert {
  pem: string; // PEM-encoded CA certificate chain
}

// Per-domain certificate entries (Postman / Insomnia parity). Each is scoped
// to a host pattern (`api.example.com`, `*.example.com`, `.example.com`) with
// an optional port. Selection is most-specific-wins; see
// `shared/protocol/cert-matcher.ts`. Desktop-only (mTLS / custom CA need
// Node TLS — the web build never applies these).
export interface HostClientCert {
  /** Stable id for list editing. */
  id: string;
  /** Host pattern. Exact, `*.sub` wildcard, or `.suffix`. */
  host: string;
  /** Optional port qualifier. Unset = any port. */
  port?: number;
  /** The mTLS client certificate material applied for matching requests. */
  cert: ClientCert;
}

export interface HostCaCert {
  id: string;
  host: string;
  port?: number;
  /** PEM-encoded CA certificate chain trusted for matching requests. */
  pem: string;
}

// Proxy Configuration
/**
 * `system` follows the computer's own proxy setting and `pac` a PAC file; both
 * pick a proxy per URL, only in the desktop app's global settings.
 */
export type ProxyType = 'none' | 'http' | 'https' | 'socks4' | 'socks5' | 'system' | 'pac';

/** A proxy type with its own host and port. */
export type ManualProxyType = Exclude<ProxyType, 'none' | 'system' | 'pac'>;

export function isManualProxyType(type: ProxyType): type is ManualProxyType {
  return type !== 'none' && type !== 'system' && type !== 'pac';
}

export const PROXY_AUTH_SCHEMES = ['basic', 'ntlm', 'negotiate'] as const;
/** `negotiate` is Kerberos with the signed-in user's own ticket. */
export type ProxyAuthScheme = (typeof PROXY_AUTH_SCHEMES)[number];

export interface ProxyConfig {
  enabled: boolean;
  type: ProxyType;
  host: string;
  port: number;
  auth?: {
    username: string;
    // SecretValue per ADR-0007: plain string (legacy/inline) or a keychain
    // handle resolved in the Electron main process at wire-signing time.
    password: SecretValue;
    /** Sign-in method of an HTTP(S) proxy; `basic` when absent. */
    scheme?: ProxyAuthScheme | undefined;
  };
  /** Address of the PAC file, for `type: 'pac'`. */
  pacUrl?: string | undefined;
  bypassList?: string[]; // List of hosts to bypass proxy
}

/**
 * Minimum TLS protocol floor (single value, not a multi-select).
 * Maps directly to Node's `tls.connect` `minVersion` option. Disabling
 * non-contiguous protocol versions (e.g. allow 1.0 + 1.2 but block 1.1) is
 * not expressible cleanly via Node's API — a single floor covers ~95% of
 * real-world need (enforce a minimum). Desktop-only (Electron).
 */
export type MinTlsVersion = 'TLSv1' | 'TLSv1.1' | 'TLSv1.2' | 'TLSv1.3';
