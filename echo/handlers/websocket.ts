import type { Context, Next } from 'hono';
import { createMessageBudget } from '../limits';
import { acceptWebSocket, type SocketLike } from '../webSocket';

const MAX_MESSAGE_BYTES = 262_144;
/** A socket that sends nothing for this long is closed. */
const IDLE_LIMIT_MS = 10 * 60_000;

/** WebSocket close codes: https://www.rfc-editor.org/rfc/rfc6455#section-7.4.1 */
const CLOSE_NORMAL = 1000;
const CLOSE_POLICY = 1008;
const CLOSE_TOO_BIG = 1009;

const encoder = new TextEncoder();

function textReply(received: string, size: number): string {
  const reply: Record<string, unknown> = {
    echo: true,
    received,
    timestamp: new Date().toISOString(),
    size,
  };
  try {
    reply.parsed = JSON.parse(received);
  } catch {
    // Not valid JSON: leave the parsed field out.
  }
  return JSON.stringify(reply);
}

export function attachWebSocketEcho(socket: SocketLike): void {
  const withinBudget = createMessageBudget();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const onGone = () => {
    closed = true;
    clearTimeout(idleTimer as number | null);
  };
  const close = (code: number, reason: string) => {
    onGone();
    socket.close(code, reason);
  };
  const restartIdleTimer = () => {
    clearTimeout(idleTimer as number | null);
    idleTimer = setTimeout(() => close(CLOSE_NORMAL, 'Idle for 10 minutes'), IDLE_LIMIT_MS);
  };

  socket.binaryType = 'arraybuffer';
  socket.addEventListener('close', onGone);
  socket.addEventListener('error', onGone);
  socket.addEventListener('message', ({ data }) => {
    // Messages already on their way when the socket was closed.
    if (closed) return;
    if (!withinBudget()) {
      close(CLOSE_POLICY, 'Too many messages in a minute');
      return;
    }
    const size =
      typeof data === 'string' ? encoder.encode(data).byteLength : (data as ArrayBuffer).byteLength;
    if (size > MAX_MESSAGE_BYTES) {
      close(CLOSE_TOO_BIG, 'Message is over 256 KB');
      return;
    }
    restartIdleTimer();
    socket.send(typeof data === 'string' ? textReply(data, size) : (data as ArrayBuffer));
  });
  restartIdleTimer();
}

/** `/ws`. A request that asks for no upgrade falls through to the HTTP echo. */
export function websocketEcho(c: Context, next: Next): Response | Promise<void> {
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return next();
  return acceptWebSocket(attachWebSocketEcho);
}
