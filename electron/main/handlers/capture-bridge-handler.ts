/**
 * Capture desktop bridge. Binds a 127.0.0.1-only HTTP listener that the Restura
 * browser extension POSTs captured sessions to. On receipt it validates the
 * payload (auth token + loopback origin + Zod schema), converts the session to
 * an OpenCollection document via the shared capture core, and pushes it to the
 * renderer to import. Desktop-only — gated via capabilities `capture.desktopBridge`.
 *
 * Security: see `capture-bridge-protocol.ts` for the auth/origin checks. The
 * server binds loopback only, requires a freshly-generated per-pairing bearer
 * token (written to a handshake file under userData), and rejects any request
 * whose Origin is not the extension or loopback (DNS-rebind / CSRF defence).
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { countCapturedRequests, sessionToOpenCollection } from '@shared/capture/to-opencollection';
import { type BrowserWindow, ipcMain } from 'electron';
import { EVENT, IPC } from '../../shared/channels';
import { createKeyedRateLimiter, rateLimited } from '../ipc/ipc-rate-limiter';
import { createValidatedHandler, NoInputSchema } from '../ipc/ipc-validators';
import { bridgePayloadSchema, isAuthorized, isLoopbackRequest } from './capture-bridge-protocol';

/** Hard cap on the request body before we even parse it (matches the Zod bounds). */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface BridgeStatus {
  running: boolean;
  port?: number;
}

interface ActiveBridge {
  server: http.Server;
  port: number;
  token: string;
}

let active: ActiveBridge | null = null;

// Start/stop mutate `active` across awaits (close, listen); overlapping calls
// (double-click, StrictMode effects) must run one at a time or the second
// start orphans the first listener. Same pattern as mock-server-handler.
let lifecycle: Promise<unknown> = Promise.resolve();

function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(task, task);
  lifecycle = run.catch(() => undefined);
  return run;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop reading but keep the socket, so the 413 still reaches the sender.
        req.pause();
        reject(new Error('payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function startCaptureBridge(
  getMainWindow: () => BrowserWindow | null
): Promise<{ status: BridgeStatus; token: string }> {
  return serialize(() => startCaptureBridgeNow(getMainWindow));
}

async function startCaptureBridgeNow(
  getMainWindow: () => BrowserWindow | null
): Promise<{ status: BridgeStatus; token: string }> {
  await stopCaptureBridgeNow();
  const token = randomBytes(32).toString('base64url');

  const server = http.createServer((req, res) => {
    void (async () => {
      const reply = (status: number, body: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      let pathname: string;
      try {
        pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      } catch {
        reply(400, { error: 'bad request' });
        return;
      }
      if (req.method !== 'POST' || pathname !== '/ingest') {
        reply(404, { error: 'not found' });
        return;
      }
      if (!isLoopbackRequest(req.headers)) {
        reply(403, { error: 'forbidden origin' });
        return;
      }
      if (!isAuthorized(req.headers, active?.token ?? '')) {
        reply(401, { error: 'unauthorized' });
        return;
      }
      let raw: string;
      try {
        raw = await readBody(req);
      } catch {
        res.setHeader('connection', 'close');
        res.once('finish', () => req.destroy());
        reply(413, { error: 'payload too large' });
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        reply(400, { error: 'invalid json' });
        return;
      }
      const parsed = bridgePayloadSchema.safeParse(json);
      if (!parsed.success) {
        reply(422, { error: 'invalid payload' });
        return;
      }
      const doc = sessionToOpenCollection(parsed.data.session, {
        name: parsed.data.name ?? 'Captured Session',
      });
      // Only acknowledge a capture something will actually import; otherwise
      // the extension would report success for a dropped session.
      const win = getMainWindow();
      const target = win && !win.isDestroyed() ? win.webContents : undefined;
      if (!target || target.isDestroyed()) {
        reply(503, { error: 'no window available to receive the capture' });
        return;
      }
      try {
        target.send(EVENT.captureReceived, doc);
      } catch {
        reply(503, { error: 'no window available to receive the capture' });
        return;
      }
      reply(200, { ok: true, items: countCapturedRequests(doc) });
    })();
  });

  // Slow-loris guards for the inbound listener (loopback-bound, low impact, but
  // a token-holder shouldn't be able to hold the socket open indefinitely).
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;

  return new Promise<{ status: BridgeStatus; token: string }>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      active = { server, port, token };
      // Pairing is via the renderer: `start` returns { port, token } over IPC and
      // the settings UI shows a `<port>:<token>` code the user pastes into the
      // extension. (No handshake file — a sandboxed extension can't read it.)
      resolve({ status: { running: true, port }, token });
    });
  });
}

export function stopCaptureBridge(): Promise<BridgeStatus> {
  return serialize(stopCaptureBridgeNow);
}

async function stopCaptureBridgeNow(): Promise<BridgeStatus> {
  if (!active) return { running: false };
  const { server } = active;
  active = null;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return { running: false };
}

export function getCaptureBridgeStatus(): BridgeStatus {
  return active ? { running: true, port: active.port } : { running: false };
}

// Lifecycle IPC is low-frequency (start/stop/status from the trusted renderer);
// a modest per-webContents quota guards against a runaway caller.
const bridgeRateLimiter = createKeyedRateLimiter(30, 60_000);

export function registerCaptureBridgeIPC(getMainWindow: () => BrowserWindow | null): void {
  // createValidatedHandler runs assertTrustedSender + input validation (the
  // canonical IPC seam); NoInputSchema rejects any unexpected payload.
  ipcMain.handle(
    IPC.captureBridge.start,
    rateLimited(
      bridgeRateLimiter,
      createValidatedHandler(IPC.captureBridge.start, NoInputSchema, async () => {
        try {
          const { status, token } = await startCaptureBridge(getMainWindow);
          // The token is returned only to the trusted renderer so it can show the
          // pairing code; it is never exposed over the HTTP surface.
          return { ok: true, status, token };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'failed to start bridge',
          };
        }
      })
    )
  );

  ipcMain.handle(
    IPC.captureBridge.stop,
    rateLimited(
      bridgeRateLimiter,
      createValidatedHandler(IPC.captureBridge.stop, NoInputSchema, async () => {
        const status = await stopCaptureBridge();
        return { ok: true, status };
      })
    )
  );

  ipcMain.handle(
    IPC.captureBridge.status,
    rateLimited(
      bridgeRateLimiter,
      createValidatedHandler(IPC.captureBridge.status, NoInputSchema, () => ({
        ok: true,
        status: getCaptureBridgeStatus(),
      }))
    )
  );
}

export function unregisterCaptureBridgeIPC(): void {
  ipcMain.removeHandler(IPC.captureBridge.start);
  ipcMain.removeHandler(IPC.captureBridge.stop);
  ipcMain.removeHandler(IPC.captureBridge.status);
}
