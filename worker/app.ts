/**
 * Backend-agnostic Hono app factory. The Cloudflare entry (`worker/index.ts`)
 * and the Node/self-hosted entry (`worker/node-entry.ts`) both build their
 * app via this function, supplying the two impl-specific bits — upstream
 * TCP proxy (CONNECT) and native WebSocket termination — as injected
 * adapters. Everything else (CORS, auth, rate limiting, gRPC, MCP, feature
 * flags, telemetry, ws-ticket) is pure fetch / pure logic and reused.
 */
import {
  PROXY_CAPABILITY_HEADER,
  PROXY_MAX_RESPONSE_HEADER,
  PROXY_STREAM_MARKER_HEADER,
  PROXY_UPSTREAM_HEADERS_HEADER,
  PROXY_UPSTREAM_STATUS_HEADER,
  PROXY_UPSTREAM_STATUS_TEXT_HEADER,
} from '@shared/protocol/proxy-limits';
import {
  COOKIE_HOPS_SIDE_CHANNEL_HEADER,
  SET_COOKIE_OMITTED_HEADER,
  SET_COOKIE_SIDE_CHANNEL_HEADER,
} from '@shared/protocol/set-cookie';
import type { Context, Next } from 'hono';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppDeps } from './adapters';
import type { Env } from './env';
import { featureFlags } from './handlers/feature-flags';
import { createGrpcHandler, grpcBodyLimit } from './handlers/grpc';
import { createGrpcReflectionHandler, grpcReflectionBodyLimit } from './handlers/grpc-reflection';
import { createGrpcWebHandler, grpcWebBodyLimit } from './handlers/grpc-web';
import { createMcpHandler } from './handlers/mcp';
import { createMcpTerminateHandler } from './handlers/mcp-terminate';
import { createProxyHandler } from './handlers/proxy';
import { createRemoteImportHandler } from './handlers/remote-import';
import { isPublicShareRead, shareRoutesFor } from './handlers/share';
import { createSyncS3Handler } from './handlers/sync-s3';
import { telemetryError } from './handlers/telemetry';
import { wsTicket } from './handlers/ws-ticket';
import {
  AUTH_FAILURE_WINDOW_MS,
  isAuthFailureBlocked,
  recordAuthFailure,
} from './middleware/authFailureLimiter';
import { rateLimitMiddleware } from './middleware/rateLimiter';
import { requestIdMiddleware } from './middleware/requestId';
import { checkCfAccessAssertion, readCfAccessConfig } from './shared/cf-access';
import { isLocalDevBypass, isLoopbackAddress, MIN_PROXY_TOKEN_LENGTH } from './shared/env';
import { timingSafeEqual } from './shared/timing-safe-equal';
import { isJsonContentType } from './shared/validate-body';

// Build-time substituted by:
//   - Vite (Cloudflare bundle): see `define` in vite.config.mts
//   - esbuild (Node bundle):    see `--define:__APP_VERSION__=...` in
//                                package.json scripts.build:server
// Falls back to 'unknown' for type-check / test contexts where neither
// substitution ran.
declare const __APP_VERSION__: string | undefined;
const VERSION = (() => {
  try {
    return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown';
  } catch {
    return 'unknown';
  }
})();

function originAllowedByPattern(origin: string, pattern: string): boolean {
  if (!pattern.includes('*')) return origin === pattern;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^.]+');
  return new RegExp(`^${escaped}$`).test(origin);
}

/**
 * Resolve the CORS origin reply. Closed-by-default:
 *   1. If `ALLOWED_ORIGIN` is set (comma-separated, supports `*` wildcards),
 *      match the request Origin against the list.
 *   2. Local-dev bypass: allow vite + localhost only.
 *   3. Otherwise (production with no ALLOWED_ORIGIN): return ''. The previous
 *      "echo the request Origin" fallback effectively granted CORS to every
 *      site on the internet, which is a security downgrade. Operators MUST
 *      set ALLOWED_ORIGIN explicitly. The first request from a missing-
 *      ALLOWED_ORIGIN production deploy gets logged once for visibility.
 */
let warnedMissingAllowedOrigin = false;

// These endpoints carry no proxy authority: feature flags are a read-only
// public kill switch, and telemetry accepts only a tightly bounded schema.
// They still pass through CORS, request IDs, and the shared rate limiter.
const PUBLIC_API_PATHS = new Set(['/api/feature-flags', '/api/telemetry/error']);

/** The `ALLOWED_ORIGIN` list (comma-separated, `*` wildcards), empty when unset. */
function configuredAllowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGIN ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolveCorsOrigin(origin: string | undefined, env: Env): string {
  if (!origin) return '';

  const configuredOrigins = configuredAllowedOrigins(env);

  if (configuredOrigins.length > 0) {
    return configuredOrigins.some((allowed) => originAllowedByPattern(origin, allowed))
      ? origin
      : '';
  }

  if (isLocalDevBypass(env)) {
    const devOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];
    return devOrigins.includes(origin) ? origin : '';
  }

  if (!warnedMissingAllowedOrigin) {
    warnedMissingAllowedOrigin = true;
    console.warn(
      '[restura] ALLOWED_ORIGIN is not set and ENVIRONMENT is not "development" — ' +
        'all cross-origin requests will be denied by CORS. Set ALLOWED_ORIGIN ' +
        'in your env (comma-separated; supports `*` wildcards) to permit the SPA.'
    );
  }
  return '';
}

/**
 * Rate-limit principal for a CF Access assertion that has ALREADY been
 * verified: its `sub` (else `email`). Reading claims is safe only after
 * verification — the signature is what makes them the user's, not the client's.
 */
function cfAccessPrincipal(verifiedAssertion: string): string {
  const payload = verifiedAssertion.split('.')[1] ?? '';
  try {
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (claims && typeof claims === 'object') {
      if ('sub' in claims && typeof claims.sub === 'string' && claims.sub) {
        return `access:${claims.sub}`;
      }
      if ('email' in claims && typeof claims.email === 'string' && claims.email) {
        return `access:${claims.email}`;
      }
    }
  } catch {
    /* verified but unparseable claims: fall through to the shared principal */
  }
  return 'access';
}

/**
 * Every `/api/*` POST route takes a JSON body. Refuse any other Content-Type
 * with 415 so a cross-site page cannot use a preflight-free "simple" request
 * (`text/plain`, form encodings) to drive the proxy — see `isJsonContentType`.
 * Runs before auth so the CSRF defence holds even when auth is bypassed.
 */
export async function requireJsonContentTypeMiddleware(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | undefined> {
  if (c.req.method === 'POST' && !isJsonContentType(c.req.header('Content-Type'))) {
    return c.json({ error: 'Content-Type must be application/json' }, 415);
  }
  await next();
  return undefined;
}

/**
 * True when the request's Origin is the server's own origin (the self-host
 * SPA is served by the same Node process that answers `/api/*`).
 */
function isSameOrigin(origin: string, requestUrl: string): boolean {
  try {
    return new URL(origin).origin === new URL(requestUrl).origin;
  } catch {
    return false;
  }
}

/**
 * True when the Origin names the host the request was addressed to, whatever
 * the scheme: a self-host SPA behind a TLS-terminating proxy sends
 * `https://host` while the server sees `http://host`.
 */
function isSameHost(origin: string, requestUrl: string): boolean {
  try {
    return new URL(origin).host === new URL(requestUrl).host;
  } catch {
    return false;
  }
}

/**
 * Proxy-token mode only: why a request that carries the valid token is still
 * refused, or null to let it through. The hosted SPA bundle inlines the token
 * (`VITE_WORKER_PROXY_TOKEN`), so the token alone does not show the caller is
 * the Restura web app (finding #3).
 *
 * Applies when `ALLOWED_ORIGIN` is set or `REQUIRE_BROWSER_ORIGIN=true`:
 *   - an `Origin` must be the server's own host or match `ALLOWED_ORIGIN`
 *     (browsers send it on every cross-origin and every non-GET request);
 *   - with no `Origin`, a `Sec-Fetch-Site` other than `same-origin` is refused;
 *   - with neither header (curl, scripts, server-to-server), the request is
 *     refused only under `REQUIRE_BROWSER_ORIGIN=true`, which the hosted
 *     Worker sets and self-host leaves off so CLI and server callers work.
 *
 * Non-browser clients can forge both headers. This stops the token being used
 * from arbitrary websites and from naive scripts; it is not authentication.
 * Cloudflare Access (REQUIRE_CF_ACCESS) is the real control.
 */
function browserOriginRefusal(c: Context<{ Bindings: Env }>): string | null {
  const requireBrowser = c.env.REQUIRE_BROWSER_ORIGIN === 'true';
  const allowedOrigins = configuredAllowedOrigins(c.env);
  if (!requireBrowser && allowedOrigins.length === 0) return null;
  const fetchSite = c.req.header('Sec-Fetch-Site')?.toLowerCase();
  const origin = c.req.header('Origin');
  if (origin) {
    if (
      fetchSite === 'same-origin' ||
      isSameHost(origin, c.req.url) ||
      allowedOrigins.some((allowed) => originAllowedByPattern(origin, allowed))
    ) {
      return null;
    }
    return 'Origin not allowed';
  }
  if (fetchSite) return fetchSite === 'same-origin' ? null : 'Origin not allowed';
  return requireBrowser ? 'Browser requests only: an Origin or Sec-Fetch-Site is required' : null;
}

/** Host names the dev-bypass server answers on: loopback only. */
const DEV_BYPASS_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * True when the request was addressed to a loopback host name. In bypass mode
 * the Origin check alone is defeated by DNS rebinding: a page on
 * `attacker.example` that rebinds its name to 127.0.0.1 is same-origin with
 * the request URL (built from its own Host header), and same-origin GETs
 * carry no Origin at all. A rebound request still carries the attacker's
 * name in Host, so refusing non-loopback Hosts closes that path.
 */
function isLoopbackHost(requestUrl: string): boolean {
  try {
    return DEV_BYPASS_HOSTS.has(new URL(requestUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Failed-auth throttle. Applied only AFTER a credential has failed, so a valid
 * token / Access assertion is never refused because others behind the same IP
 * (NAT, a reverse proxy without TRUST_PROXY) failed; brute force gains nothing,
 * since an over-budget failing attempt gets 429 instead of a verdict.
 */
function rejectAuth(c: Context<{ Bindings: Env }>, error: string): Response {
  if (isAuthFailureBlocked(c)) {
    return c.json({ error: 'Too many failed authentication attempts' }, 429, {
      'Retry-After': String(Math.ceil(AUTH_FAILURE_WINDOW_MS / 1000)),
    });
  }
  recordAuthFailure(c);
  return c.json({ error }, 401);
}

export async function proxyAuthMiddleware(
  c: Context<{ Bindings: Env }>,
  next: Next
): Promise<Response | void> {
  if (
    c.req.method === 'OPTIONS' ||
    PUBLIC_API_PATHS.has(c.req.path) ||
    // Share-link ciphertext is public by design: the key is in the URL fragment.
    isPublicShareRead(c.req.method, c.req.path)
  ) {
    return next();
  }
  if (isLocalDevBypass(c.env)) {
    if (!isLoopbackHost(c.req.url)) {
      return c.json(
        {
          error: 'Host not allowed: the auth bypass answers only on localhost / 127.0.0.1 / [::1]',
        },
        403
      );
    }
    // Node only (the self-host entry records the TCP peer): Host is
    // client-chosen, so also require the socket peer to be loopback. Unset on
    // Workers/Miniflare, where the path is unchanged. A containerised dev
    // stack sees the bridge gateway as its peer; it opts out explicitly with
    // DEV_BYPASS_ALLOW_REMOTE_PEER=true and relies on a 127.0.0.1-only port
    // binding instead (docker-compose.local.yml).
    const peer = c.get('peerAddress');
    if (
      peer !== undefined &&
      !isLoopbackAddress(peer) &&
      c.env.DEV_BYPASS_ALLOW_REMOTE_PEER !== 'true'
    ) {
      return c.json(
        { error: 'Peer not allowed: the auth bypass accepts only loopback connections' },
        403
      );
    }
    // No credential stands between a browser and the proxy in bypass mode,
    // so CORS alone (which only hides the reply) is not enough: refuse any
    // browser request whose Origin is neither the server's own nor allowed.
    const origin = c.req.header('Origin');
    if (origin && !isSameOrigin(origin, c.req.url) && !resolveCorsOrigin(origin, c.env)) {
      return c.json({ error: 'Origin not allowed' }, 403);
    }
    return next();
  }

  const configuredToken = c.env.WORKER_PROXY_TOKEN;
  if (configuredToken && configuredToken.length < MIN_PROXY_TOKEN_LENGTH) {
    // Fail closed like missing auth config: a short token is guessable.
    console.error(
      `[restura] WORKER_PROXY_TOKEN must be at least ${MIN_PROXY_TOKEN_LENGTH} characters ` +
        `(got ${configuredToken.length}); refusing all /api requests. Generate one with: openssl rand -hex 32`
    );
    return c.json(
      { error: `WORKER_PROXY_TOKEN must be at least ${MIN_PROXY_TOKEN_LENGTH} characters` },
      503
    );
  }
  if (configuredToken) {
    const providedToken =
      c.req.header('X-Restura-Proxy-Token') ??
      c.req.header('Authorization')?.replace(/^Bearer\s+/i, '');
    if (providedToken && timingSafeEqual(providedToken, configuredToken)) {
      // A right token from the wrong place is not a failed login: answer 403
      // without counting it against the client's address.
      const refusal = browserOriginRefusal(c);
      if (refusal) return c.json({ error: refusal }, 403);
      // Only one token value can pass, so the principal is constant.
      c.set('authPrincipal', 'proxy-token');
      return next();
    }
    return rejectAuth(c, 'Unauthorized');
  }

  if (c.env.REQUIRE_CF_ACCESS === 'true') {
    const access = readCfAccessConfig(c.env);
    if (!access) {
      return c.json(
        { error: 'REQUIRE_CF_ACCESS needs CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD to be set' },
        503
      );
    }
    const assertion = c.req.header('Cf-Access-Jwt-Assertion');
    const verdict = assertion ? await checkCfAccessAssertion(assertion, access) : 'invalid';
    if (assertion && verdict === 'valid') {
      c.set('authPrincipal', cfAccessPrincipal(assertion));
      return next();
    }
    if (verdict === 'unavailable') {
      // The certs endpoint is down: the caller did nothing wrong, so answer
      // 503 without counting it against their IP (that would end in 429).
      return c.json({ error: 'Cloudflare Access signing keys are unavailable; try again' }, 503);
    }
    return rejectAuth(c, 'Cloudflare Access authentication required');
  }

  // Most often a fresh clone running `npm run dev` without `.dev.vars`: say
  // how to fix it. Names only public config, so safe on a deployed Worker.
  return c.json(
    {
      error:
        'Worker proxy authentication is not configured. Set WORKER_PROXY_TOKEN or ' +
        'REQUIRE_CF_ACCESS; for local development copy .dev.vars.example to .dev.vars.',
    },
    503
  );
}

/**
 * Register the Restura API + health endpoints on a Hono app. Accepts an
 * existing instance so the Node entry can pass the same app that
 * `@hono/node-ws#createNodeWebSocket` is bound to (the WS upgrade handler
 * must be registered on that exact instance).
 */
export function createApp(
  deps: AppDeps,
  baseApp?: Hono<{ Bindings: Env }>
): Hono<{ Bindings: Env }> {
  const app = baseApp ?? new Hono<{ Bindings: Env }>();

  // Health / readiness probes — outside /api/* so they bypass auth, CORS,
  // and rate-limit. Cheap and side-effect-free; safe for K8s liveness probes.
  app.get('/health', (c) => c.json({ status: 'ok', version: VERSION }));
  app.get('/ready', (c) => c.json({ status: 'ready', version: VERSION }));

  app.use(
    '/api/*',
    cors({
      origin: (origin, c) => resolveCorsOrigin(origin, c.env),
      // The streaming proxy forwards the upstream reply's own headers (ETag,
      // X-RateLimit-*, custom X-*) as real response headers, plus cookies, the
      // real status, withheld headers and its marker in side channels; a
      // cross-origin SPA (VITE_WORKER_URL builds) can only read them when
      // exposed. `*` exposes every header because this CORS is never
      // credentialed (no `credentials: true`); the explicit names stay for
      // browsers that predate the wildcard.
      exposeHeaders: [
        '*',
        SET_COOKIE_SIDE_CHANNEL_HEADER,
        SET_COOKIE_OMITTED_HEADER,
        COOKIE_HOPS_SIDE_CHANNEL_HEADER,
        PROXY_CAPABILITY_HEADER,
        PROXY_STREAM_MARKER_HEADER,
        PROXY_MAX_RESPONSE_HEADER,
        PROXY_UPSTREAM_STATUS_HEADER,
        PROXY_UPSTREAM_STATUS_TEXT_HEADER,
        PROXY_UPSTREAM_HEADERS_HEADER,
      ],
    })
  );
  // Before auth / rate limiting so the proxy's own rejections carry it too
  // (the renderer tells them apart from upstream replies with it).
  app.use('/api/*', async (c, next) => {
    c.header(PROXY_CAPABILITY_HEADER, '1');
    await next();
  });
  app.use('/api/*', requestIdMiddleware);
  app.use('/api/*', requireJsonContentTypeMiddleware);
  app.use('/api/*', proxyAuthMiddleware);
  app.use('/api/*', rateLimitMiddleware);

  app.post(
    '/api/proxy',
    createProxyHandler(deps.tcpProxy, deps.nodeFetch, deps.maxProxyBodyBytes, deps.maxResponseBytes)
  );
  app.post('/api/import/fetch', createRemoteImportHandler(deps.nodeFetch));
  app.post('/api/sync/s3', createSyncS3Handler(deps.nodeFetch));
  app.post('/api/grpc', grpcBodyLimit, createGrpcHandler(deps.nodeFetch));
  app.post(
    '/api/grpc/reflection',
    grpcReflectionBodyLimit,
    createGrpcReflectionHandler(deps.nodeFetch)
  );
  app.post('/api/grpc-web', grpcWebBodyLimit, createGrpcWebHandler(deps.nodeFetch));
  app.post('/api/mcp', createMcpHandler(deps.nodeFetch));
  app.post('/api/mcp/terminate', createMcpTerminateHandler(deps.nodeFetch));
  app.post('/api/telemetry/error', telemetryError);
  app.get('/api/feature-flags', featureFlags);
  app.post('/api/ws-ticket', wsTicket);
  app.get('/api/ws', deps.websocketHandler);
  const share = shareRoutesFor(deps);
  app.post('/api/share', share.create);
  app.get('/api/share/:id', share.read);
  app.delete('/api/share/:id', share.remove);

  // Unknown API routes answer a JSON 404 on both entries. Scoped to /api/* so
  // the Node entry's SPA fallback (mounted after this) keeps serving the rest
  // instead of masking API typos as 200 index.html.
  app.all('/api/*', (c) => c.json({ error: 'Not Found' }, 404));

  return app;
}
