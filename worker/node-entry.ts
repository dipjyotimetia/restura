/**
 * Node / Docker entry — single-process server that hosts both the SPA static
 * files and the `/api/*` Hono app on one port. Wires the same `createApp`
 * factory the Cloudflare entry uses, but supplies Node-native adapters for
 * the two Cloudflare-only features (CONNECT proxy, native WebSocket).
 */
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createNodeWebSocket } from '@hono/node-ws';
import { UPSTREAM_IDLE_TIMEOUTS } from '@shared/protocol/proxy-limits';
import { Hono } from 'hono';
import { setGlobalDispatcher } from 'undici';
import type { WebSocketHandler } from './adapters';
import { createApp } from './app';
import type { Env } from './env';
import { capRelayClientFrames, createNodeWebsocketHandler } from './handlers/websocket-node';
import { socketClientIpMiddleware } from './middleware/rateLimiter';
import {
  parseHeadersFile,
  parseVisualizerSandboxHeaders,
  securityHeadersMiddleware,
} from './middleware/securityHeaders';
import { REVALIDATE, serveSpaFiles } from './middleware/staticCache';
import { MIN_PROXY_TOKEN_LENGTH, nodeDnsGuardOptions } from './shared/env';
import { createNodeGuardedFetch, envProxyDispatcher } from './shared/guarded-fetch-node';
import { maxResponseBytesFromEnv } from './shared/max-response';
import { FsShareStore } from './shared/share-store-fs';
import { createHttpsViaConnectProxy, createHttpViaProxy } from './shared/tcp-proxy-node';

// The Node bundle lives at `dist/server/index.mjs`; the SPA at `dist/web/`.
// Resolve relative to the bundle so the same Docker WORKDIR works for both.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATIC_ROOT = process.env.RESTURA_STATIC_ROOT ?? path.resolve(__dirname, '..', 'web');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';

// Honour HTTP_PROXY / HTTPS_PROXY / NO_PROXY for upstream fetches. Handler
// upstream calls go through `nodeFetch` (below), which builds its own
// dispatchers when a proxy is configured: proxied
// destinations go to the operator's proxy, `NO_PROXY` ones are dialed directly
// and pinned to the SSRF-validated address. The global dispatcher covers any
// remaining global `fetch` (e.g. the Cloudflare Access key fetch). The
// explicit per-request `upstreamProxy` path frames its own CONNECT/HTTP via
// node:net and keeps precedence. No-op when neither var is set.
const hasEnvProxy = Boolean(
  process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy
);
if (hasEnvProxy) {
  setGlobalDispatcher(envProxyDispatcher({ ...UPSTREAM_IDLE_TIMEOUTS }));
}

// DNS-pinned upstream fetch shared by every HTTP-shaped route (proxy, gRPC,
// gRPC-Web, gRPC reflection over h2, MCP, remote import). It validates the
// resolved addresses at dial time, so a DNS rebind between the SSRF check and
// the connect cannot reach an internal host.
const nodeFetch = createNodeGuardedFetch({ envProxy: hasEnvProxy });

const app = new Hono<{ Bindings: Env }>();

// `c.env` is auto-populated from Cloudflare bindings on Workers; in Node we
// have to inject it ourselves from process.env. MUST mutate (Object.assign)
// rather than reassign — @hono/node-ws stamps `incoming` and a symbol-keyed
// connection token onto the SAME env object reference it passed into
// app.fetch, and reads them back later when the upgrade fires. Replacing
// `c.env = {...}` orphans those, breaking every WebSocket upgrade.
app.use('*', async (c, next) => {
  const additions = {
    ENVIRONMENT: process.env.ENVIRONMENT,
    ALLOWED_ORIGIN: process.env.ALLOWED_ORIGIN,
    WORKER_PROXY_TOKEN: process.env.WORKER_PROXY_TOKEN,
    REQUIRE_BROWSER_ORIGIN: process.env.REQUIRE_BROWSER_ORIGIN,
    REQUIRE_CF_ACCESS: process.env.REQUIRE_CF_ACCESS,
    CF_ACCESS_TEAM_DOMAIN: process.env.CF_ACCESS_TEAM_DOMAIN,
    CF_ACCESS_AUD: process.env.CF_ACCESS_AUD,
    DEV_BYPASS_AUTH: process.env.DEV_BYPASS_AUTH,
    DEV_BYPASS_ALLOW_REMOTE_PEER: process.env.DEV_BYPASS_ALLOW_REMOTE_PEER,
    ALLOW_PRIVATE_IPS: process.env.ALLOW_PRIVATE_IPS,
    RATE_LIMITER: process.env.RATE_LIMITER as 'binding' | 'binding-shadow' | 'map' | undefined,
    SHARE_MAX_CREATES_PER_DAY: process.env.SHARE_MAX_CREATES_PER_DAY,
  };
  if (c.env) {
    Object.assign(c.env, additions);
  } else {
    // No bindings object yet. Assign the additions; never replace an env
    // @hono/node-ws has already stamped (see the comment above).
    (c as { env: typeof additions }).env = additions;
  }
  await next();
});

// Rate-limit by the socket peer: client-sent CF-Connecting-IP / True-Client-IP
// are only honoured behind an operator-declared reverse proxy (TRUST_PROXY=true).
app.use(
  '*',
  socketClientIpMiddleware((c) => getConnInfo(c).remote.address, process.env.TRUST_PROXY === 'true')
);

// SPA security headers, parsed from the `_headers` file shipped with the SPA
// (public/_headers) so the policy lives in one place. Skips /api/*.
let spaHeaders: Record<string, string> = {};
let sandboxHeaders: Record<string, string> = {};
try {
  const headersFile = readFileSync(path.join(STATIC_ROOT, '_headers'), 'utf-8');
  spaHeaders = parseHeadersFile(headersFile);
  sandboxHeaders = parseVisualizerSandboxHeaders(headersFile);
} catch {
  console.warn(
    `[restura] ${path.join(STATIC_ROOT, '_headers')} not found — SPA served without security headers`
  );
}
app.use(
  '*',
  securityHeadersMiddleware(spaHeaders, process.env.TRUST_PROXY === 'true', sandboxHeaders)
);

const { injectWebSocket, upgradeWebSocket, wss } = createNodeWebSocket({ app });
// 1 MiB client frames, as the Cloudflare relay and the desktop handler cap them.
capRelayClientFrames(wss);

// DNS-guard configuration is a process-level concern (operator sets it via
// .env), so snapshot it at startup and bake it into the adapter closures.
// Changing it requires a container restart, which is the expected behaviour.
// Same localhost gate as every handler (isLocalDevBypass): ENVIRONMENT=development
// alone must not let an authenticated caller dial loopback via upstreamProxy/WS.
const dnsGuardOpts = nodeDnsGuardOptions(process.env);

// Refuse to start in misconfigured rate-limit modes: 'binding' / 'binding-
// shadow' both require the Cloudflare Rate-Limiting binding object, which
// Node cannot supply. Silently falling back to the isolate limiter (the
// previous behaviour) hides the misconfiguration permanently.
if (
  process.env.WORKER_PROXY_TOKEN &&
  process.env.WORKER_PROXY_TOKEN.length < MIN_PROXY_TOKEN_LENGTH
) {
  console.error(
    `[restura] WORKER_PROXY_TOKEN is shorter than ${MIN_PROXY_TOKEN_LENGTH} characters — every /api request will be refused with 503. Use: openssl rand -hex 32`
  );
}

const rateLimiterMode = process.env.RATE_LIMITER;
if (rateLimiterMode === 'binding' || rateLimiterMode === 'binding-shadow') {
  console.error(
    `[restura] RATE_LIMITER='${rateLimiterMode}' is Cloudflare-only and has no Node equivalent. ` +
      `Use RATE_LIMITER=map (the Node default) or omit the variable.`
  );
  process.exit(1);
}

// Opt-in share links (ADR 0047 phase 3): ciphertext-only filesystem store,
// off unless the operator sets SHARE_ENABLED=true. Expired shares are swept
// hourly (and refused on read regardless).
const shareStore =
  process.env.SHARE_ENABLED === 'true'
    ? new FsShareStore(path.resolve(process.env.SHARE_DIR ?? path.join(process.cwd(), 'shares')))
    : undefined;
if (shareStore) {
  const sweep = () => {
    shareStore.sweepExpired(Date.now()).catch((err: unknown) => {
      console.warn(
        `[restura] share sweep failed: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    });
  };
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();
}

// Register all API + health routes on the same Hono instance so the WS
// upgrade hook (bound to `app` above) can intercept `/api/ws`.
createApp(
  {
    tcpProxy: {
      httpsViaConnectProxy: createHttpsViaConnectProxy(dnsGuardOpts),
      httpViaProxy: createHttpViaProxy(dnsGuardOpts),
    },
    // @hono/node-ws's upgradeWebSocket generics differ across versions. Adapt
    // its return to the Worker env middleware createApp registers.
    websocketHandler: createNodeWebsocketHandler(
      (createEvents) => upgradeWebSocket(createEvents) as WebSocketHandler,
      dnsGuardOpts
    ),
    nodeFetch,
    maxResponseBytes: maxResponseBytesFromEnv(process.env.MAX_RESPONSE_MB),
    ...(shareStore ? { shareStore } : {}),
  },
  app
);

// SPA fallback. Mount AFTER createApp so `/api/*` and `/health` take priority.
app.use('/*', ...serveSpaFiles(path.relative(process.cwd(), STATIC_ROOT) || '.'));
// SPA hash-routing means unknown paths still need to serve index.html. The
// SPA renders the right route from the URL hash; the server just needs to
// hand the shell back.
app.get('*', async (c) => {
  try {
    const html = await fs.readFile(path.join(STATIC_ROOT, 'index.html'), 'utf-8');
    return c.html(html, 200, { 'Cache-Control': REVALIDATE });
  } catch {
    return c.text('SPA bundle not found — did the build stage run?', 500);
  }
});

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`[restura] listening on http://${info.address}:${info.port}`);
  console.log(`[restura] static root: ${STATIC_ROOT}`);
});

injectWebSocket(server);

let shuttingDown = false;
const shutdown = (signal: NodeJS.Signals): void => {
  // A second signal (SIGINT then SIGTERM, or a double Ctrl-C) must not call
  // close() again or arm a second hard-exit timer.
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[restura] received ${signal}, draining connections`);
  server.close((err) => {
    if (err) console.error('[restura] server close failed:', err.message);
    process.exit(err ? 1 : 0);
  });
  // close() only stops accepting: idle keep-alive sockets would otherwise hold
  // the drain open until the 10s backstop below (and exit 1).
  if ('closeIdleConnections' in server) server.closeIdleConnections();
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
