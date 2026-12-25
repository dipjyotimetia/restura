// connect-node's HTTP/2 session manager with the two things it cannot do itself:
// report the header block of a failed call, and wait for a proxy tunnel.
import type { IncomingHttpHeaders } from 'node:http2';
import type { Duplex } from 'node:stream';
import { Http2SessionManager } from '@connectrpc/connect-node';
import type { LeadingHeadersSink } from './grpc-leading-headers';

type ManagerArgs = ConstructorParameters<typeof Http2SessionManager>;

export interface SessionHooks {
  onLeadingHeaders?: LeadingHeadersSink | undefined;
  /**
   * Opens the connection a session runs on. `http2.connect` wants its socket at
   * once, and a stream that only fills in later loses the end of a fast answer in
   * Electron ("Premature close"), so the socket is opened before the session.
   */
  openSocket?: (() => Promise<Duplex>) | undefined;
}

function toRecord(headers: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name.startsWith(':')) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}

export class GrpcSessionManager extends Http2SessionManager {
  readonly #hooks: SessionHooks;
  readonly #opened: Duplex[];

  constructor(hooks: SessionHooks, ...[url, pingOptions, sessionOptions]: ManagerArgs) {
    const opened: Duplex[] = [];
    const createConnection = (): Duplex => {
      const socket = opened.shift();
      if (!socket) throw new Error('The connection through the proxy was lost');
      return socket;
    };
    super(url, pingOptions, {
      ...sessionOptions,
      ...(hooks.openSocket ? { createConnection } : {}),
    } as ManagerArgs[2]);
    this.#hooks = hooks;
    this.#opened = opened;
  }

  override async request(
    ...args: Parameters<Http2SessionManager['request']>
  ): ReturnType<Http2SessionManager['request']> {
    const { openSocket, onLeadingHeaders } = this.#hooks;
    if (openSocket && !['open', 'idle'].includes(this.state())) {
      this.#opened.push(await openSocket());
    }
    try {
      const stream = await super.request(...args);
      if (onLeadingHeaders) {
        stream.once('response', (headers) => onLeadingHeaders(toRecord(headers)));
      }
      return stream;
    } finally {
      for (const unused of this.#opened.splice(0)) unused.destroy();
    }
  }
}
