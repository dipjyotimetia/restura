/**
 * `GET /api/ws?ticket=<id>` — WebSocket upgrade handler (Gap #5). Accepts the
 * client side of a `WebSocketPair`, dereferences the one-shot ticket created
 * by `/api/ws-ticket`, opens the upstream WebSocket via the documented
 * Workers `fetch(target, { headers: { Upgrade: 'websocket' } })` pattern,
 * pipes messages bidirectionally with a 1MB per-frame cap.
 *
 * Worker is a transparent pass-through: no payload inspection, no JSON
 * parsing. Same SSRF / header policy applies as for /api/proxy.
 */

import { sanitizeRequestHeaders } from '@shared/protocol/header-policy';
import { validateWsUrl } from '@shared/protocol/websocket-proxy';
import { WS_MAX_FRAME_BYTES } from '@shared/protocol/ws-frame';
import type { Context } from 'hono';
import type { Env } from '../env';
import { isLocalDevBypass, allowPrivateIPs as readAllowPrivateIPs } from '../shared/env';
import { consumeTicket } from './ws-ticket';

const MAX_FRAME_BYTES = WS_MAX_FRAME_BYTES; // the cap every backend shares

import { closeReason, errorText, relayCloseCode } from '../shared/ws-relay';

// Hoisted: TextEncoder is stateless, allocating one per frame would churn GC.
const TEXT_ENCODER = new TextEncoder();

// Cloudflare-runtime augmentations the global lib.dom doesn't ship: WebSocket
// has .accept() / .send() on both ends of a pair, fetch() Response gains
// .webSocket when upstream upgrades. Declared inline so we don't pull in
// @cloudflare/workers-types into the shared package.
interface CfWebSocket {
  accept(): void;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', cb: (ev: { data: string | ArrayBuffer }) => void): void;
  addEventListener(type: 'close', cb: (ev: { code: number; reason: string }) => void): void;
  addEventListener(type: 'error', cb: (ev: unknown) => void): void;
}
interface WebSocketPairInstance {
  0: CfWebSocket;
  1: CfWebSocket;
}
interface WebSocketPairConstructor {
  new (): WebSocketPairInstance;
}
declare const WebSocketPair: WebSocketPairConstructor;

export async function websocketHandler(c: Context<{ Bindings: Env }>): Promise<Response> {
  if (c.req.header('Upgrade') !== 'websocket') {
    return c.json({ error: 'Upgrade: websocket required' }, 426);
  }
  const ticket = c.req.query('ticket');
  if (!ticket) {
    return c.json({ error: 'Missing ticket query param' }, 400);
  }
  const spec = consumeTicket(ticket);
  if (!spec) {
    return c.json({ error: 'Invalid or expired ticket' }, 401);
  }

  const allowLocalhost = isLocalDevBypass(c.env);
  const allowPrivateIPs = readAllowPrivateIPs(c.env);
  const validation = validateWsUrl(spec.target, { allowLocalhost, allowPrivateIPs });
  if (!validation.ok) {
    return c.json({ error: `Invalid target: ${validation.error}` }, 400);
  }

  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();

  // 101 Switching Protocols handing the client socket back to the runtime.
  // `ResponseInit.webSocket` is typed by the Worker lib as the full `WebSocket`;
  // our narrow `CfWebSocket` only models the members we use, so the single cast
  // here bridges that gap (vs. the previous `as unknown as ResponseInit` ×3).
  const upgradeResponse = (): Response =>
    new Response(null, { status: 101, webSocket: client as unknown as WebSocket });

  // Open the upstream via fetch() with Upgrade header — documented Workers
  // pattern for outbound WS-client connections.
  const upstreamUrl = spec.target.replace(/^ws/, 'http');
  // Sanitize only the user-supplied headers, then add the handshake headers:
  // REQUEST_DENY strips `Upgrade`, so setting it before sanitizing made the
  // upstream fetch a plain GET that never upgrades.
  const sanitisedHeaders: Record<string, string> = {
    ...sanitizeRequestHeaders(spec.headers ?? {}),
    Upgrade: 'websocket',
    ...(spec.protocols && spec.protocols.length > 0
      ? { 'Sec-WebSocket-Protocol': spec.protocols.join(',') }
      : {}),
  };
  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(upstreamUrl, { headers: sanitisedHeaders, redirect: 'manual' });
  } catch (err) {
    server.close(1011, closeReason(`Upstream connect failed: ${errorText(err)}`));
    return upgradeResponse();
  }
  const upstream = upstreamRes.webSocket as CfWebSocket | null;
  if (!upstream) {
    server.close(1002, 'Upstream did not upgrade');
    return upgradeResponse();
  }
  upstream.accept();

  // Bidirectional pipe with frame-size cap. Fast-path string frames via
  // char-length × 4 (UTF-8 max bytes/codepoint) before encoding; only when
  // the upper-bound is over budget do we actually encode to count.
  const sizeOf = (data: string | ArrayBuffer): number => {
    if (typeof data === 'string') {
      if (data.length * 4 <= MAX_FRAME_BYTES) return data.length;
      return TEXT_ENCODER.encode(data).byteLength;
    }
    return data.byteLength;
  };
  const pipe = (src: CfWebSocket, dst: CfWebSocket): void => {
    src.addEventListener('message', (ev) => {
      if (sizeOf(ev.data) > MAX_FRAME_BYTES) {
        src.close(1009, 'Frame too large');
        dst.close(1009);
        return;
      }
      try {
        dst.send(ev.data);
      } catch {
        /* peer closed */
      }
    });
    src.addEventListener('close', (ev) => {
      try {
        dst.close(relayCloseCode(ev.code), closeReason(ev.reason));
      } catch {
        /* already closed */
      }
    });
  };
  pipe(server, upstream);
  pipe(upstream, server);

  return upgradeResponse();
}
