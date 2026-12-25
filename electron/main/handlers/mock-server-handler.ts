/**
 * Desktop mock server. Binds a local HTTP listener (127.0.0.1 only) that
 * replays mock routes compiled by the renderer (`buildMockRoutes`). Lets users
 * point a frontend at http://127.0.0.1:PORT and get recorded/stub responses
 * without a live backend. Desktop-only — the web build can't bind a listener
 * (gated via capabilities `mock.localServer`).
 */
import http from 'node:http';
import type { MockRoute, MockServerStatus } from '@shared/mock-types';
import { createLogger } from '@shared/runtime/logger';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { assertTrustedSender } from '../ipc/ipc-validators';

const log = createLogger('mock-server');

export type { MockRoute, MockServerStatus };

const RouteSchema: z.ZodType<MockRoute> = z.object({
  method: z.string().min(1).max(16),
  path: z.string().min(1).max(2048),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
  body: z.string().max(7 * 1024 * 1024), // headroom: base64 inflates bytes ~4/3
  bodyEncoding: z.literal('base64').optional(),
  delayMs: z.number().int().min(0).max(60_000).optional(),
});

const StartSchema = z.object({
  collectionId: z.string().min(1).max(256),
  // Port 0 lets the OS assign a free port (returned to the renderer).
  port: z.number().int().min(0).max(65535).optional(),
  routes: z.array(RouteSchema).max(2000),
});

// ---------------------------------------------------------------------------
// Pure matching / templating (exported for tests)
// ---------------------------------------------------------------------------

/**
 * Build a RegExp for a route path: `:p` is one segment, `{p}` one segment or a part of
 * it, `*` the rest. A `:` inside a segment is literal (`documents:commit`).
 */
function pathToRegExp(pattern: string): RegExp {
  const segments = pattern.split('/').map((seg) => {
    if (seg === '*') return '.*';
    if (seg.startsWith(':')) return '[^/]+';
    return seg
      .split(/(\{[^}]+\})/)
      .map((part, i) => (i % 2 === 1 ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('');
  });
  return new RegExp(`^${segments.join('/')}/?$`);
}

/** Sorts literal segments before partly literal ones, then placeholders, then `*`. */
function specificity(pattern: string): string {
  const rank = (seg: string) => {
    if (seg === '*') return '0';
    if (/^(?::.*|\{[^}]+\})$/.test(seg)) return '1';
    return seg.includes('{') ? '2' : '3';
  };
  return pattern.split('/').map(rank).join('');
}

/** The route whose method (or '*') and path match best: exact paths, then the most specific. */
export function matchRoute(
  routes: MockRoute[],
  method: string,
  pathname: string
): MockRoute | null {
  const candidates = routes.filter(
    (r) => r.method === '*' || r.method.toUpperCase() === method.toUpperCase()
  );
  // Prefer an exact path match before falling back to pattern matching.
  const exact = candidates.find((r) => r.path === pathname);
  if (exact) return exact;
  const matches = candidates.filter((r) => pathToRegExp(r.path).test(pathname));
  return matches.reduce<MockRoute | null>(
    (best, r) => (best && specificity(best.path) >= specificity(r.path) ? best : r),
    null
  );
}

/** Expand a small set of dynamic tokens so mock bodies can vary per request. */
export function expandTemplate(body: string): string {
  return body
    .replace(/\{\{\$randomUUID\}\}/g, () => crypto.randomUUID())
    .replace(/\{\{\$timestamp\}\}/g, () => String(Math.floor(Date.now() / 1000)))
    .replace(/\{\{\$isoTimestamp\}\}/g, () => new Date().toISOString())
    .replace(/\{\{\$randomInt\}\}/g, () => String(Math.floor(Math.random() * 1000)));
}

/**
 * DNS-rebinding guard: the listener only answers requests whose `Host` is
 * exactly a loopback literal/name with the bound port. A rebound hostname
 * (evil.example resolving to 127.0.0.1) arrives with its own name in `Host`
 * and is refused, so a web page cannot read mock responses cross-origin.
 */
export function isAllowedMockHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.toLowerCase();
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  // Clients omit the default port from Host (RFC 9110 §7.2).
  return names.some((n) => h === `${n}:${port}` || (port === 80 && h === n));
}

/** Origins a frontend under development is served from: this computer, over plain HTTP. */
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

/**
 * `headers` for a reply that the calling page may read: a page on this computer
 * gets its own origin allowed, in place of whatever the recorded backend
 * allowed. Any other origin gets the headers as they are, so a website still
 * cannot read mock responses.
 */
export function withLocalCors(
  headers: Record<string, string>,
  origin: string | undefined
): Record<string, string> {
  if (!origin || !LOCAL_ORIGIN.test(origin)) return headers;
  const kept = Object.entries(headers).filter(
    ([name]) => !/^(access-control-.*|vary)$/i.test(name)
  );
  const vary = Object.entries(headers).find(([name]) => name.toLowerCase() === 'vary')?.[1];
  return {
    ...Object.fromEntries(kept),
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    ...(kept.length > 0
      ? { 'access-control-expose-headers': kept.map(([name]) => name).join(', ') }
      : {}),
    vary: vary ? `${vary}, Origin` : 'Origin',
  };
}

/** The reply to a CORS preflight from a page on this computer, or null for any other request. */
function preflightHeaders(req: http.IncomingMessage): Record<string, string> | null {
  const { origin } = req.headers;
  const method = req.headers['access-control-request-method'];
  if (req.method !== 'OPTIONS' || !method || !origin || !LOCAL_ORIGIN.test(origin)) return null;
  const requested = req.headers['access-control-request-headers'];
  return {
    ...withLocalCors({}, origin),
    'access-control-allow-methods': method,
    ...(requested ? { 'access-control-allow-headers': requested } : {}),
  };
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

interface ActiveServer {
  server: http.Server;
  port: number;
  collectionId: string;
  routes: MockRoute[];
}

let active: ActiveServer | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Start/stop mutate the single `active` slot across awaits (close, listen), so
// overlapping calls must run one at a time — otherwise two starts both pass the
// stop step and the second overwrites `active`, orphaning the first listener.
let lifecycle: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(task, task);
  lifecycle = run.catch(() => undefined);
  return run;
}

export function startMockServer(opts: {
  collectionId: string;
  port?: number;
  routes: MockRoute[];
}): Promise<MockServerStatus> {
  return serialize(() => startMockServerNow(opts));
}

async function startMockServerNow(opts: {
  collectionId: string;
  port?: number;
  routes: MockRoute[];
}): Promise<MockServerStatus> {
  await stopMockServerNow();

  const routes = opts.routes;
  let boundPort = -1; // set once listening; requests cannot arrive earlier
  const server = http.createServer((req, res) => {
    if (!isAllowedMockHost(req.headers.host, boundPort)) {
      res.writeHead(421, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Misdirected request: unexpected Host header' }));
      return;
    }
    const preflight = preflightHeaders(req);
    if (preflight) {
      res.writeHead(204, preflight);
      res.end();
      return;
    }
    const jsonHeaders = withLocalCors({ 'content-type': 'application/json' }, req.headers.origin);
    void (async () => {
      const method = req.method ?? 'GET';
      const pathname = (() => {
        try {
          return new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        } catch {
          return req.url ?? '/';
        }
      })();

      // A server answers HEAD wherever it answers GET; Node leaves the body out.
      const route =
        matchRoute(routes, method, pathname) ??
        (method === 'HEAD' ? matchRoute(routes, 'GET', pathname) : null);
      if (!route) {
        res.writeHead(404, jsonHeaders);
        res.end(JSON.stringify({ error: 'No matching mock route', method, path: pathname }));
        return;
      }
      if (route.delayMs && route.delayMs > 0) await delay(route.delayMs);
      const headers = withLocalCors(
        { ...route.headers, 'x-restura-mock': 'true' },
        req.headers.origin
      );
      try {
        res.writeHead(route.status, headers);
        // Base64 routes carry binary bytes — decode and send raw, never templated.
        if (route.bodyEncoding === 'base64') {
          res.end(Buffer.from(route.body, 'base64'));
        } else {
          res.end(expandTemplate(route.body));
        }
      } catch (err) {
        // A user-configured header with invalid characters throws ERR_INVALID_CHAR
        // from writeHead — without this the response hangs open. Surface a 500
        // instead (headers may be partially unsendable, so guard that too).
        log.error('invalid mock route response', {
          error: err instanceof Error ? err.message : String(err),
        });
        if (!res.headersSent) {
          try {
            res.writeHead(500, jsonHeaders);
          } catch {
            /* socket already unusable */
          }
        }
        res.end(
          JSON.stringify({
            error: 'Invalid mock route response',
          })
        );
      }
    })();
  });

  return new Promise<MockServerStatus>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    // 127.0.0.1 only — never expose the mock on a routable interface.
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : (opts.port ?? 0);
      boundPort = port;
      active = { server, port, collectionId: opts.collectionId, routes };
      resolve({
        running: true,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        collectionId: opts.collectionId,
        routeCount: routes.length,
      });
    });
  });
}

export function stopMockServer(): Promise<MockServerStatus> {
  return serialize(stopMockServerNow);
}

// How long in-flight responses get to flush on stop before sockets are forced
// shut. Without the cap a parked `delayMs` route (up to 60s) would block stop and
// every serialized start queued behind it.
const STOP_DRAIN_MS = 500;

async function stopMockServerNow(): Promise<MockServerStatus> {
  if (!active) return { running: false };
  const { server } = active;
  active = null;
  await new Promise<void>((resolve) => {
    const force = setTimeout(() => server.closeAllConnections(), STOP_DRAIN_MS);
    force.unref?.();
    server.close(() => {
      clearTimeout(force);
      resolve();
    });
    server.closeIdleConnections();
  });
  return { running: false };
}

export function getMockStatus(): MockServerStatus {
  if (!active) return { running: false };
  return {
    running: true,
    port: active.port,
    baseUrl: `http://127.0.0.1:${active.port}`,
    collectionId: active.collectionId,
    routeCount: active.routes.length,
  };
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

export function registerMockServerIPC(): void {
  ipcMain.handle(IPC.mock.start, async (event, payload) => {
    assertTrustedSender(IPC.mock.start, event);
    const parsed = StartSchema.safeParse(payload);
    if (!parsed.success) return { ok: false, error: z.prettifyError(parsed.error) };
    try {
      const status = await startMockServer(parsed.data);
      return { ok: true, status };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to start mock server',
      };
    }
  });

  ipcMain.handle(IPC.mock.stop, async (event) => {
    assertTrustedSender(IPC.mock.stop, event);
    try {
      const status = await stopMockServer();
      return { ok: true, status };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to stop mock server',
      };
    }
  });

  ipcMain.handle(IPC.mock.status, (event) => {
    assertTrustedSender(IPC.mock.status, event);
    return { ok: true, status: getMockStatus() };
  });
}

export function unregisterMockServerIPC(): void {
  ipcMain.removeHandler(IPC.mock.start);
  ipcMain.removeHandler(IPC.mock.stop);
  ipcMain.removeHandler(IPC.mock.status);
}
