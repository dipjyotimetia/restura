import { createServer, type Server as HttpServer, type RequestListener } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { useServer as useGraphqlWsServer } from 'graphql-ws/use/ws';
import { type WebSocket, WebSocketServer } from 'ws';
import { bindLocalhost, closeServer } from '../utils/serverHelpers';
import { schema as graphqlSchema } from './graphqlSchema';

export interface MockWsServerHandle {
  port: number;
  url: string;
  connectionCount: () => number;
  receivedMessages: () => Array<{ kind: 'text' | 'binary'; payload: string }>;
  graphqlSubscribePayloads: () => Array<Record<string, unknown>>;
  /** Close frames received from /echo clients (code + UTF-8 reason). */
  clientCloses: () => Array<{ code: number; reason: string }>;
  reset: () => void;
  close: () => Promise<void>;
}

/** `?code=`, or 1000 when it is one an endpoint may not send (RFC 6455 §7.4): `ws` throws on those. */
function closeCode(params: URLSearchParams): number {
  const code = Number(params.get('code') ?? '1000');
  const sendable =
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999);
  return Number.isInteger(code) && sendable ? code : 1000;
}

/** `?reason=`, cut to the 123 bytes a close frame has room for (RFC 6455 §5.5). */
function closeReason(params: URLSearchParams, fallback: string): string {
  const bytes = Buffer.from(params.get('reason') ?? fallback);
  // `stream` drops a character that the cut splits.
  return new TextDecoder().decode(bytes.subarray(0, 123), { stream: true });
}

/**
 * Multi-purpose mock WebSocket server. Behaviors keyed by URL path:
 *
 *   /echo     — echoes every text/binary message back unchanged.
 *   /echo-deflate — same echo, but the server accepts permessage-deflate.
 *   /chat     — broadcasts each text frame to all peers.
 *   /ping     — pings the client on `PING_ME` and reports tracked pongs on `REPORT`.
 *   /close    — closes with the `code`/`reason` taken from the path query.
 *   /graphql  — graphql-transport-ws via the SDK's `useServer` adapter,
 *               backed by the same schema as the HTTP `/graphql` endpoint.
 *   /graphql-forbidden — same, but every connection_init is refused (4403).
 *   /graphql-drop — same, but the socket closes right after `subscribe`, with
 *               the `code`/`reason` taken from the path query (default 1000).
 */
export async function startMockWsServer(
  opts: { port?: number; tls?: { key: string | Buffer; cert: string | Buffer } } = {}
): Promise<MockWsServerHandle> {
  let connectionCount = 0;
  const received: Array<{ kind: 'text' | 'binary'; payload: string }> = [];
  const graphqlSubscribePayloads: Array<Record<string, unknown>> = [];
  const clientCloses: Array<{ code: number; reason: string }> = [];
  const chatPeers = new Set<WebSocket>();

  // wss:// when given cert material — the WebSocket upgrade logic is identical
  // over an https server; only the listening socket differs.
  const requestListener: RequestListener = (_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' });
    res.end('upgrade required');
  };
  const httpServer: HttpServer = opts.tls
    ? (createHttpsServer(
        { key: opts.tls.key, cert: opts.tls.cert },
        requestListener
      ) as unknown as HttpServer)
    : createServer(requestListener);
  const scheme = opts.tls ? 'wss' : 'ws';

  // graphql-ws's `useServer` registers its own message handlers, so its
  // upgrades need a dedicated WebSocketServer; mixing them with our manual
  // `connection` listener confuses both sides.
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const wssGraphql = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  // Accepts permessage-deflate so clients can verify the negotiated extension
  // and the desktop per-connection compression toggle.
  const wssDeflate = new WebSocketServer({ noServer: true, perMessageDeflate: true });

  // Negotiate the first subprotocol the client offers from a known list, so
  // tests can verify Sec-WebSocket-Protocol round-trips through the upgrade.
  const SUPPORTED_SUBPROTOCOLS = ['restura.echo.v1', 'restura.echo.v2', 'graphql-transport-ws'];

  httpServer.on('upgrade', (req, socket, head) => {
    const url = req.url ?? '/';
    const target = url.startsWith('/graphql') ? wssGraphql : wss;
    const offered = (req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const chosen = offered.find((p) => SUPPORTED_SUBPROTOCOLS.includes(p));
    if (target === wss && offered.length > 0 && !chosen) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.startsWith('/echo-deflate')) {
      // Upgrade with compression, then reuse the plain server's /echo behaviour.
      wssDeflate.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
      return;
    }
    target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
  });

  useGraphqlWsServer(
    {
      schema: graphqlSchema,
      onConnect: (ctx) => !ctx.extra.request.url?.startsWith('/graphql-forbidden'),
      onSubscribe: (_ctx, _id, payload) => {
        graphqlSubscribePayloads.push(payload as unknown as Record<string, unknown>);
      },
    },
    wssGraphql
  );

  wss.on('connection', (ws, req) => {
    connectionCount += 1;
    const url = req.url ?? '/';

    if (url.startsWith('/echo')) {
      ws.once('close', (code, reason) => clientCloses.push({ code, reason: reason.toString() }));
      ws.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (isBinary) {
          received.push({ kind: 'binary', payload: buf.toString('hex') });
          ws.send(buf, { binary: true });
        } else {
          const text = buf.toString('utf8');
          received.push({ kind: 'text', payload: text });
          ws.send(`echo:${text}`);
        }
      });
      return;
    }

    if (url.startsWith('/chat')) {
      chatPeers.add(ws);
      ws.once('close', () => chatPeers.delete(ws));
      ws.on('message', (data) => {
        const text = data.toString();
        received.push({ kind: 'text', payload: text });
        for (const peer of chatPeers) {
          if (peer.readyState === peer.OPEN) peer.send(text);
        }
      });
      return;
    }

    // Ping/pong path: server pings the client and tracks pong replies.
    // Cap the buffer so a misbehaving test can't grow it without bound.
    if (url.startsWith('/ping')) {
      const pongs: Buffer[] = [];
      const PONG_CAP = 32;
      ws.on('pong', (data) => {
        if (pongs.length >= PONG_CAP) return;
        pongs.push(data);
      });
      ws.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (!isBinary && buf.toString('utf8') === 'PING_ME') {
          ws.ping('mock-ping');
          return;
        }
        if (!isBinary && buf.toString('utf8') === 'REPORT') {
          ws.send(JSON.stringify({ pongs: pongs.map((p) => p.toString('utf8')) }));
          pongs.length = 0;
        }
      });
      return;
    }

    // Close-code path: closes with the code embedded in the path query.
    // /close?code=4001&reason=bye
    if (url.startsWith('/close')) {
      const params = new URL(url, 'http://localhost').searchParams;
      const code = closeCode(params);
      const reason = closeReason(params, 'normal');
      ws.send('about-to-close');
      setTimeout(() => ws.close(code, reason), 5);
      return;
    }

    ws.close(1008, 'unknown path');
  });

  // Track graphql-ws connections for the connectionCount metric.
  wssGraphql.on('connection', (ws, req) => {
    connectionCount += 1;
    if (!req.url?.startsWith('/graphql-drop')) return;
    const params = new URL(req.url, 'http://localhost').searchParams;
    ws.on('message', (data) => {
      if (!data.toString().includes('"type":"subscribe"')) return;
      ws.close(closeCode(params), closeReason(params, ''));
    });
  });

  const port = await bindLocalhost(httpServer, opts.port);

  return {
    port,
    url: `${scheme}://127.0.0.1:${port}`,
    connectionCount: () => connectionCount,
    receivedMessages: () => received.slice(),
    graphqlSubscribePayloads: () => graphqlSubscribePayloads.slice(),
    clientCloses: () => clientCloses.slice(),
    reset: () => {
      connectionCount = 0;
      received.splice(0, received.length);
      clientCloses.splice(0, clientCloses.length);
      graphqlSubscribePayloads.splice(0, graphqlSubscribePayloads.length);
      chatPeers.clear();
    },
    close: async () => {
      // With noServer:true, wss.close(cb) only fires cb once wss.clients is
      // empty. ws.terminate() destroys the underlying socket synchronously but
      // the WebSocket 'close' event (which removes clients from the set) fires
      // asynchronously. Calling wss.close() before those events propagate causes
      // it to wait indefinitely, blowing the 60-second Playwright teardown budget.
      // Fix: register each client's 'close' listener first, then await them all
      // before calling wss.close() so the clients set is guaranteed empty.
      const terminated = [...wss.clients, ...wssGraphql.clients, ...wssDeflate.clients].map(
        (client) =>
          new Promise<void>((resolve) => {
            if (client.readyState === client.CLOSED) {
              resolve();
              return;
            }
            client.once('close', resolve);
            try {
              client.terminate();
            } catch {
              resolve();
            }
          })
      );
      chatPeers.clear();
      await Promise.all(terminated);
      await Promise.all([
        new Promise<void>((resolve) => wss.close(() => resolve())),
        new Promise<void>((resolve) => wssGraphql.close(() => resolve())),
        new Promise<void>((resolve) => wssDeflate.close(() => resolve())),
      ]);
      await closeServer(httpServer);
    },
  };
}
