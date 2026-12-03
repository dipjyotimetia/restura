import type { Env } from '../env';

/**
 * Strict development-bypass gate. ENVIRONMENT='development' alone is NOT
 * enough — must also be running under Miniflare (auto-detected) OR have an
 * explicit DEV_BYPASS_AUTH=true binding (set only in .dev.vars). A preview
 * or production deploy that accidentally inherits ENVIRONMENT=development
 * MUST still trigger the normal auth path AND the production-strict
 * SSRF guards (no allowLocalhost).
 *
 * Used by both the auth middleware (worker/index.ts) and every handler that
 * needs to relax SSRF checks for local development (worker/handlers/*.ts).
 * Centralised here so the security contract has one source of truth.
 */
export function isLocalDevBypass(env: Env): boolean {
  if (env.ENVIRONMENT !== 'development') return false;
  const inMiniflare = typeof (globalThis as { MINIFLARE?: unknown }).MINIFLARE !== 'undefined';
  return inMiniflare || env.DEV_BYPASS_AUTH === 'true';
}

/**
 * Process-level DNS-guard options for the Node/self-host adapters (CONNECT /
 * HTTP upstream proxy, Node WebSocket). Uses the same gate as every handler
 * (`isLocalDevBypass`): ENVIRONMENT='development' alone MUST NOT allow
 * loopback dials. Node has no Miniflare, so localhost is only allowed with an
 * explicit DEV_BYPASS_AUTH=true.
 */
export function nodeDnsGuardOptions(env: Env): {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
} {
  return { allowLocalhost: isLocalDevBypass(env), allowPrivateIPs: allowPrivateIPs(env) };
}

/**
 * Self-hosted enterprises opt into RFC 1918 / link-local / CGNAT upstreams
 * via `ALLOW_PRIVATE_IPS=true`. Centralised so call-sites can't drift on
 * the env-var name or the truthiness check (`'true'` vs `'1'` vs etc.).
 */
export function allowPrivateIPs(env: Env): boolean {
  return env.ALLOW_PRIVATE_IPS === 'true';
}

/** Minimum length of a configured `WORKER_PROXY_TOKEN` (`openssl rand -hex 32` is 64). */
export const MIN_PROXY_TOKEN_LENGTH = 32;

/** True for a loopback socket address: 127.0.0.0/8, ::1, or IPv4-mapped 127.x. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.toLowerCase().replace(/^::ffff:/, '');
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}
