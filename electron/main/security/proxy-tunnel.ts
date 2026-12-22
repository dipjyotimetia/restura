/**
 * Outbound proxy tunnels for every desktop transport that is not plain HTTP:
 * WebSocket, Socket.IO, SSE, MCP, gRPC, Kafka, MQTT and AI calls.
 *
 * One primitive, {@link openProxyTunnel}, opens a raw TCP connection to a
 * target through the configured proxy (CONNECT for `http` / `https` proxies,
 * SOCKS4a / SOCKS5 otherwise). The adapters below shape it for each client
 * library: an `http(s).Agent`, a `createConnection` callback, an undici
 * connector, and a lazily opened stream for APIs that need a socket now.
 *
 * The proxy resolves the target's name (as with curl's `-x`), so there is no
 * local DNS answer to check or pin. Callers run the URL-level SSRF guard first.
 */
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import * as net from 'node:net';
import { Duplex } from 'node:stream';
import * as tls from 'node:tls';
import { findProxyRefusal } from '@shared/protocol/abort-error';
import { selectCertForUrl } from '@shared/protocol/cert-matcher';
import type { buildConnector } from 'undici';
import { getExecutionPolicy } from './execution-policy';
import { proxyBasicToken } from './required-secret';
import { createSecureLookup, openSocksSocket } from './socks-tunnel';

export interface ProxyEndpoint {
  enabled?: boolean;
  type: 'http' | 'https' | 'socks4' | 'socks5';
  host: string;
  port: number;
  auth?: { username: string; password: unknown };
}

/** The origin host and port a tunnel leads to. */
export interface TunnelTarget {
  host: string;
  port: number;
  /** Negotiate TLS with the target inside the tunnel. */
  secure: boolean;
}

/** Longest wait for the proxy to connect and answer CONNECT. */
const CONNECT_TIMEOUT_MS = 30_000;
/** A CONNECT answer is a short header block; anything longer is not a proxy. */
const MAX_CONNECT_HEAD_BYTES = 64 * 1024;

function unbracket(host: string): string {
  return host.replace(/^\[(.*)\]$/, '$1');
}

function bracket(host: string): string {
  const bare = unbracket(host);
  return net.isIP(bare) === 6 ? `[${bare}]` : bare;
}

/** `scheme://host:port` for undici's ProxyAgent, with IPv6 hosts bracketed. */
export function proxyUri(proxy: Pick<ProxyEndpoint, 'type' | 'host' | 'port'>): string {
  return `${proxy.type}://${bracket(proxy.host)}:${proxy.port}`;
}

/**
 * The default trust store plus `pem`. Used where a custom CA must not cut off
 * publicly signed endpoints: the proxy itself, and AI provider calls.
 */
export function withDefaultCAs(pem: string): string[] {
  return [...tls.getCACertificates('default'), pem];
}

/**
 * TLS options for the connection to an `https://` proxy. The Settings CA for
 * the proxy's host (else the global one) is added to the default roots, so both
 * a company-signed and a publicly signed proxy verify. "Verify SSL
 * certificates" is about targets: the proxy is always verified, because it is
 * sent the proxy password.
 */
export function proxyTlsOptions(proxy: Pick<ProxyEndpoint, 'host' | 'port'>): { ca?: string[] } {
  const { caCert, caCertificates } = getExecutionPolicy().certificates;
  const pem =
    selectCertForUrl(`https://${bracket(proxy.host)}:${proxy.port}`, caCertificates)?.pem ??
    caCert?.pem;
  return pem ? { ca: withDefaultCAs(pem) } : {};
}

/** SNI and certificate-check host. An IP literal is never sent as SNI (RFC 6066). */
export function tlsIdentity(hostname: string): { host: string; servername?: string } {
  const host = unbracket(hostname);
  return net.isIP(host) === 0 ? { host, servername: host } : { host };
}

/**
 * The proxy could not open the tunnel. Carries `ECONNREFUSED` because, for the
 * client library waiting on it, this is a dial that failed: gRPC reports
 * UNAVAILABLE and mqtt.js surfaces the message instead of dropping it.
 */
export class ProxyTunnelError extends Error {
  override name = 'ProxyTunnelError';
  readonly code = 'ECONNREFUSED';
}

function abortError(): Error {
  const error = new Error('Operation cancelled.');
  error.name = 'AbortError';
  return error;
}

function connectRefusal(status: string, head = ''): Error {
  if (status !== '407') {
    return new Error(`Proxy refused the connection (HTTP ${status} to CONNECT)`);
  }
  const schemes = [...head.matchAll(/^proxy-authenticate:\s*([A-Za-z0-9-]+)/gim)].map((m) => m[1]);
  const offered = schemes.length > 0 ? ` (it accepts ${schemes.join(', ')})` : '';
  return new Error(
    `Proxy authentication required (407)${offered}. Check the username and password in Settings → Proxy; only Basic is supported.`
  );
}

/**
 * undici reports any connection that failed as a bare `fetch failed`. Give the
 * reason instead: what the proxy answered, else the cause (a refused SOCKS
 * sign-in, a certificate that did not verify).
 */
export function explainProxiedFetchError(error: unknown): unknown {
  const status = /\((\d{3})\)/.exec(findProxyRefusal(error)?.message ?? '')?.[1];
  if (!status) {
    const { message, cause } = error as { message?: string; cause?: unknown };
    if (message !== 'fetch failed' || !(cause instanceof Error)) return error;
    if (cause.message) return cause;
    // Several addresses tried: Node's AggregateError has no message of its own.
    const [first] = cause instanceof AggregateError ? (cause.errors as unknown[]) : [];
    return first instanceof Error ? first : error;
  }
  return new ProxyTunnelError(connectRefusal(status).message, { cause: error });
}

function openConnectTunnel(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const authority = `${bracket(targetHost)}:${targetPort}`;
    if (/[\s\u0000-\u001f\u007f]/.test(authority)) throw new Error('Invalid proxy target host');
    const token = proxyBasicToken(proxy.auth);
    const request =
      `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n` +
      `${token ? `Proxy-Authorization: ${token}\r\n` : ''}\r\n`;

    const dial = {
      port: proxy.port,
      // The proxy host is the user's own setting: private and loopback are
      // legitimate; cloud metadata stays blocked.
      lookup: createSecureLookup(proxy.host, true, true),
    };
    const viaTls = proxy.type === 'https';
    const socket: net.Socket = viaTls
      ? tls.connect({
          ...dial,
          ...tlsIdentity(proxy.host),
          ...proxyTlsOptions(proxy),
          ALPNProtocols: ['http/1.1'],
        })
      : net.connect({ ...dial, host: unbracket(proxy.host) });

    let head = Buffer.alloc(0);
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('readable', onReadable);
      socket.off('error', fail);
      socket.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      finish();
    };
    const fail = (cause: Error): void =>
      settle(() => {
        socket.destroy();
        reject(cause);
      });
    const onAbort = (): void => fail(abortError());
    const onClose = (): void =>
      fail(new Error('Proxy closed the connection before answering CONNECT'));
    const onReadable = (): void => {
      for (let chunk = socket.read(); chunk !== null; chunk = socket.read()) {
        head = Buffer.concat([head, chunk as Buffer]);
      }
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) {
        if (head.length > MAX_CONNECT_HEAD_BYTES) {
          fail(new Error('The proxy answered CONNECT with an oversized header'));
        }
        return;
      }
      const text = head.subarray(0, end).toString('latin1');
      const statusLine = text.split('\r\n', 1)[0] ?? '';
      if (!/^HTTP\/1\.[01] 2\d\d/.test(statusLine)) {
        const status = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine)?.[1];
        fail(
          status
            ? connectRefusal(status, text)
            : new Error('The proxy did not answer CONNECT with an HTTP response')
        );
        return;
      }
      const rest = head.subarray(end + 4);
      settle(() => {
        // A target that speaks first may already have bytes here; they wait
        // for the tunnel's owner.
        if (rest.length > 0) socket.unshift(rest);
        resolve(socket);
      });
    };
    const timer = setTimeout(
      () => fail(new Error(`Proxy did not answer within ${CONNECT_TIMEOUT_MS}ms`)),
      CONNECT_TIMEOUT_MS
    );
    socket.on('readable', onReadable);
    socket.once('error', fail);
    socket.once('close', onClose);
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once(viaTls ? 'secureConnect' : 'connect', () => socket.write(request));
  });
}

/** Open a raw TCP connection to the target through the proxy. */
export async function openProxyTunnel(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal
): Promise<net.Socket> {
  const open = proxy.type.startsWith('socks') ? openSocksSocket : openConnectTunnel;
  try {
    return await open(proxy, targetHost, targetPort, signal);
  } catch (error) {
    if (!(error instanceof Error) || error.name === 'AbortError' || 'code' in error) throw error;
    throw new ProxyTunnelError(error.message, { cause: error });
  }
}

function startTls(
  socket: Duplex,
  target: TunnelTarget,
  tlsOptions: tls.ConnectionOptions
): tls.TLSSocket {
  return tls.connect({ ...tlsOptions, ...tlsIdentity(target.host), socket });
}

/** Tunnel to the target and, when `secure`, finish the TLS handshake with it. */
export async function connectThroughProxy(
  proxy: ProxyEndpoint,
  target: TunnelTarget,
  tlsOptions: tls.ConnectionOptions = {},
  signal?: AbortSignal
): Promise<net.Socket> {
  const socket = await openProxyTunnel(proxy, target.host, target.port, signal);
  if (!target.secure) return socket;
  return new Promise((resolve, reject) => {
    const secure = startTls(socket, target, tlsOptions);
    const timer = setTimeout(
      () => secure.destroy(new Error(`TLS handshake timed out after ${CONNECT_TIMEOUT_MS}ms`)),
      CONNECT_TIMEOUT_MS
    );
    const onAbort = (): void => {
      secure.destroy(abortError());
    };
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const onError = (error: Error): void => {
      done();
      socket.destroy();
      reject(error);
    };
    secure.once('error', onError);
    secure.once('secureConnect', () => {
      done();
      secure.off('error', onError);
      resolve(secure);
    });
  });
}

type SocketCallback = (error: Error | null, socket: Duplex) => void;

/**
 * Node's asynchronous `createConnection` contract: return nothing, answer
 * through the callback. The dial always goes to `target`, whatever host the
 * request names, so a library cannot move the connection elsewhere.
 *
 * `options.timeout` bounds the dial and then arms the socket's idle timer, as
 * `net.connect` does: it is how a request (and `ws`'s `handshakeTimeout`)
 * notices a silent proxy or target.
 */
export function proxiedCreateConnection(
  proxy: ProxyEndpoint,
  target: TunnelTarget,
  tlsOptions: tls.ConnectionOptions = {}
): (options: unknown, callback: SocketCallback) => undefined {
  return (options, callback) => {
    const { timeout } = options as { timeout?: number };
    const dial = new AbortController();
    const timer = timeout ? setTimeout(() => dial.abort(), timeout) : undefined;
    connectThroughProxy(proxy, target, tlsOptions, dial.signal).then(
      (socket) => {
        clearTimeout(timer);
        if (timeout) socket.setTimeout(timeout);
        callback(null, socket);
      },
      (error: Error) => {
        clearTimeout(timer);
        const reason = dial.signal.aborted
          ? new ProxyTunnelError(`Connecting through the proxy timed out after ${timeout}ms`)
          : error;
        // Node never reads the socket of a failed dial.
        callback(reason, undefined as never);
      }
    );
    return undefined;
  };
}

/** An `http(s).Agent` whose every socket is a tunnel to `target`. */
export function createProxiedAgent(
  proxy: ProxyEndpoint,
  target: TunnelTarget,
  options: HttpsAgent['options'] = {}
): HttpAgent {
  const agent = target.secure ? new HttpsAgent(options) : new HttpAgent(options);
  agent.createConnection = proxiedCreateConnection(
    proxy,
    target,
    options as tls.ConnectionOptions
  ) as typeof agent.createConnection;
  return agent;
}

/** An undici `connect` function that tunnels to `target` (used for SOCKS). */
export function proxiedUndiciConnector(
  proxy: ProxyEndpoint,
  target: TunnelTarget,
  tlsOptions: tls.ConnectionOptions = {}
): ReturnType<typeof buildConnector> {
  return ((_options: unknown, callback: (error: Error | null, socket: unknown) => void) => {
    connectThroughProxy(proxy, target, {
      ...tlsOptions,
      ALPNProtocols: ['http/1.1'],
    }).then(
      (socket) => callback(null, socket),
      (error: Error) => callback(error, null)
    );
  }) as ReturnType<typeof buildConnector>;
}

/**
 * A tunnel as a plain stream. The dial starts at once, and reads and writes wait
 * for it: `http2.connect` and mqtt.js need a stream synchronously.
 */
class TunnelStream extends Duplex {
  #socket: net.Socket | undefined;
  #targetEnded = false;
  readonly #abort: AbortController;

  /**
   * `layered`: TLS runs on top. When the target hangs up, a plain stream closes
   * itself once read. Under TLS that would cut off bytes the TLS reader still
   * has to take, so the TLS socket, which copied `allowHalfOpen: false` when it
   * was attached, ends first and then ends this stream.
   */
  constructor(open: (signal: AbortSignal) => Promise<net.Socket>, layered: boolean) {
    const abort = new AbortController();
    super({
      allowHalfOpen: false,
      construct: (callback) => {
        open(abort.signal).then((socket) => {
          this.#attach(socket, layered);
          callback();
        }, callback);
      },
    });
    this.#abort = abort;
  }

  #attach(socket: net.Socket, layered: boolean): void {
    this.#socket = socket;
    socket.on('data', (chunk: Buffer) => {
      if (!this.push(chunk)) socket.pause();
    });
    socket.on('end', () => {
      this.#targetEnded = true;
      this.allowHalfOpen = layered;
      this.push(null);
    });
    socket.on('error', (error) => this.destroy(error));
    // After a clean end the last bytes may still wait for a slow reader; the
    // stream then closes itself once they are read.
    socket.on('close', () => {
      if (!this.#targetEnded) this.destroy();
    });
  }

  // Node holds `_destroy` back until `construct` answers, so abort the dial here.
  override destroy(error?: Error): this {
    this.#abort.abort();
    return super.destroy(error);
  }

  override _read(): void {
    this.#socket?.resume();
  }

  override _write(chunk: Buffer, _encoding: string, callback: (error?: Error | null) => void) {
    // The target is gone, so there is no one to take a TLS close_notify.
    if (this.#targetEnded) callback();
    else this.#socket?.write(chunk, callback);
  }

  override _final(callback: () => void): void {
    if (!this.#socket || this.#socket.destroyed) callback();
    else this.#socket.end(callback);
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.#socket?.destroy();
    callback(error);
  }
}

/** A stream to `target` through the proxy, usable before the tunnel is open. */
export function lazyProxyStream(
  proxy: ProxyEndpoint,
  target: TunnelTarget,
  tlsOptions: tls.ConnectionOptions = {}
): Duplex {
  const tunnel = new TunnelStream(
    (signal) => openProxyTunnel(proxy, target.host, target.port, signal),
    target.secure
  );
  if (!target.secure) return tunnel;
  const secure = startTls(tunnel, target, tlsOptions);
  // A failed dial destroys the tunnel; report that reason, not a bare close.
  tunnel.on('error', (error) => secure.destroy(error));
  return secure;
}

/**
 * An open tunnel for a library that adds TLS to the target itself and refuses a
 * socket that is already encrypted, as the one to an `https://` proxy is.
 * `layered` says whether it will.
 */
export async function openPlainProxyTunnel(
  layered: boolean,
  ...args: Parameters<typeof openProxyTunnel>
): Promise<Duplex> {
  const socket = await openProxyTunnel(...args);
  return socket instanceof tls.TLSSocket ? new TunnelStream(async () => socket, layered) : socket;
}
