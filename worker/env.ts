/**
 * Worker environment bindings. Lives in its own module so other files
 * (handlers, middleware, adapters, the Node entry) can import without
 * pulling in the Cloudflare-specific `worker/index.ts`.
 */

export type Env = {
  ENVIRONMENT?: string;
  ALLOWED_ORIGIN?: string;
  WORKER_PROXY_TOKEN?: string;
  /**
   * Token mode only. `'true'` refuses a request that carries a valid proxy
   * token but neither an `Origin` nor `Sec-Fetch-Site` header (curl, scripts),
   * so the token baked into a public SPA bundle cannot be replayed as a plain
   * HTTP client. On for the hosted Worker (wrangler.jsonc); off by default for
   * self-host so CLI / server-to-server callers keep working. Both headers are
   * forgeable by a non-browser client: this raises the bar, it is not auth.
   */
  REQUIRE_BROWSER_ORIGIN?: string;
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
  RATE_LIMITER_BINDING?: RateLimitBindingLike;
  /**
   * Cloudflare only: per-client budget for `/api/sync/s3`, which needs more
   * calls than the proxy's 100/min. Without it the route is metered by the
   * per-isolate limiter only.
   */
  SYNC_RATE_LIMITER_BINDING?: RateLimitBindingLike;
  /**
   * Cloudflare only: one shared (not per-client) budget across every route
   * that makes outbound requests (`OUTBOUND_API_PATHS`). Caps the egress one
   * Cloudflare location serves however many client addresses are used.
   */
  GLOBAL_RATE_LIMITER_BINDING?: RateLimitBindingLike;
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

/** The Cloudflare Rate Limiting binding (`unsafe.bindings` type `ratelimit`). */
export interface RateLimitBindingLike {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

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
