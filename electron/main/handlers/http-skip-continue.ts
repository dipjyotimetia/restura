import type * as net from 'node:net';
import type * as tls from 'node:tls';
import type { buildConnector } from 'undici';

const CONTINUE = 'HTTP/1.1 100';
const END = '\r\n\r\n';
/** Longer than any real `100 Continue`: from here on it is left to undici. */
const MAX_HEAD_BYTES = 16 * 1024;

/** Whether `head` is, or can still become, the start of a `100` answer. */
function mayContinue(head: string): boolean {
  const start = head.slice(0, CONTINUE.length).replace('HTTP/1.0', 'HTTP/1.1');
  return CONTINUE.startsWith(start);
}

/**
 * Drops `100 Continue` answers in front of the first real one. A server may
 * send one that nobody asked for (RFC 9110 section 15.2), and undici closes the
 * connection on it. undici reads an HTTP/1.1 socket with `read()` alone, so
 * that is where the bytes are taken out.
 */
export function skipContinue(socket: net.Socket): void {
  if ((socket as tls.TLSSocket).alpnProtocol === 'h2') return;
  const read = socket.read.bind(socket);
  let held: Buffer = Buffer.alloc(0);
  socket.read = (size?: number) => {
    for (;;) {
      const chunk = read(size) as Buffer | null;
      if (chunk === null) return null;
      held = Buffer.concat([held, chunk]);
      let head = held.toString('latin1', 0, MAX_HEAD_BYTES);
      let end = head.indexOf(END);
      while (end >= 0 && head.length >= CONTINUE.length && mayContinue(head)) {
        held = held.subarray(end + END.length);
        head = held.toString('latin1', 0, MAX_HEAD_BYTES);
        end = head.indexOf(END);
      }
      if (held.length > 0 && (!mayContinue(head) || held.length >= MAX_HEAD_BYTES)) {
        socket.read = read;
        return held;
      }
    }
  };
}

/** The connector with {@link skipContinue} on each socket it opens. */
export function wrapConnectorSkipContinue(
  innerConnect: ReturnType<typeof buildConnector>
): ReturnType<typeof buildConnector> {
  type Callback = Parameters<ReturnType<typeof buildConnector>>[1];
  return ((opts: Parameters<typeof innerConnect>[0], callback: Callback) =>
    innerConnect(opts, ((...args: Parameters<Callback>) => {
      if (args[1]) skipContinue(args[1]);
      callback(...args);
    }) as Callback)) as ReturnType<typeof buildConnector>;
}
