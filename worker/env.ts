/**
 * Worker environment bindings. Lives in its own module so other files
 * (handlers, middleware, adapters, the Node entry) can import without
 * pulling in the Cloudflare-specific `worker/index.ts`.
 */

export type Env = {
  ENVIRONMENT?: string;
  ALLOWED_ORIGIN?: string;
  WORKER_PROXY_TOKEN?: string;
  REQUIRE_CF_ACCESS?: string;
  /** Access team name, or its `<team>.cloudflareaccess.com` host. Needed by REQUIRE_CF_ACCESS. */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Access application audience tag. Needed by REQUIRE_CF_ACCESS. */
  CF_ACCESS_AUD?: string;
  /**
   * Explicit dev-bypass switch. MUST also have ENVIRONMENT=='development'.
   * Set only in .dev.vars / .env for self-hosted dev; never in production.
   */
  DEV_BYPASS_AUTH?: string;
  /** Node dev bypass only: accept a non-loopback socket peer (container port mapping). */
  DEV_BYPASS_ALLOW_REMOTE_PEER?: string;
  /**
   * Relax the SSRF guard to allow RFC 1918 / link-local / CGNAT upstreams.
   * For self-hosted enterprise deployments that need to reach internal
   * services. Off by default; carries DNS-rebind caveats (see SELF_HOSTING.md).
   */
  ALLOW_PRIVATE_IPS?: string;
  /**
   * Rate-limiter implementation switch:
   *   - 'binding'        — Cloudflare Rate Limiting binding (production).
   *   - 'binding-shadow' — call binding, log decisions, but enforce via legacy
   *                        isolate limiter (validation period during rollout).
   *   - 'map' or unset   — legacy per-isolate Map (also the Node default).
   */
  RATE_LIMITER?: 'binding' | 'binding-shadow' | 'map';
  RATE_LIMITER_BINDING?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  /**
   * Optional R2 bucket for share links (ADR 0047 phase 3). Unset by default:
   * `/api/share` then answers 501. See the commented block in wrangler.jsonc.
   */
  SHARE_BUCKET?: R2BucketLike;
  /**
   * Optional global cap on share creates per UTC day (per process / isolate).
   * Unset = no global cap (the per-client 10/hour limit still applies).
   */
  SHARE_MAX_CREATES_PER_DAY?: string;
};

/** The subset of Cloudflare's `R2Bucket` the share store uses. */
export interface R2BucketLike {
  put(
    key: string,
    value: string,
    options: { customMetadata: Record<string, string>; httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(
    key: string
  ): Promise<{ text(): Promise<string>; customMetadata?: Record<string, string> } | null>;
  delete(key: string): Promise<void>;
}
