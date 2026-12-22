/**
 * The HTTP `CONNECT` exchange with a proxy, including sign-in. One
 * implementation for the desktop app, the CLI and the self-host server, which
 * each open the connection to the proxy themselves and pass it in.
 *
 * NTLM and Negotiate sign in a connection, not a request: every leg must travel
 * on the same socket, which is why an HTTP client library cannot do it.
 */
import type { Duplex } from 'node:stream';
import type { ProxyAuthScheme } from '../types/security';
import { createType1Message, createType3Message, parseType2Message } from './ntlm-message';

/** Produces the `Proxy-Authorization` value of each leg. */
export interface ProxyAuthenticator {
  first(): string | undefined | Promise<string>;
  /** Answers the proxy's challenge token. */
  next?(challenge: string): string | Promise<string>;
}

/** The subset of the `kerberos` package used for sign-in. */
export interface KerberosContext {
  step(challenge: string): Promise<string>;
}
export interface KerberosModule {
  initializeClient(service: string, options: { mechOID: number }): Promise<KerberosContext>;
}

/** Longest wait for the proxy to connect and answer CONNECT. */
export const PROXY_CONNECT_TIMEOUT_MS = 30_000;
/** A CONNECT answer is a short header block; anything longer is not a proxy. */
const MAX_HEAD_BYTES = 64 * 1024;
/** The error page of a sign-in leg. */
const MAX_CHALLENGE_BODY_BYTES = 1024 * 1024;
/** NTLM needs two legs, Kerberos one or two. */
const MAX_LEGS = 5;

/** `GSS_MECH_OID_SPNEGO`: what a `Negotiate` challenge asks for, on every platform. */
const SPNEGO = 6;

export const KERBEROS_UNAVAILABLE =
  'Kerberos proxy sign-in needs the optional native "kerberos" module, which could not be loaded';

export function basicProxyAuth(username: string, password: string): ProxyAuthenticator {
  const token = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  return { first: () => token };
}

/** `username` may be `DOMAIN\user`. The password itself is never sent. */
export function ntlmProxyAuth(username: string, password: string): ProxyAuthenticator {
  return {
    first: () => `NTLM ${createType1Message()}`,
    next: (challenge) =>
      `NTLM ${createType3Message(parseType2Message(challenge), { username, password })}`,
  };
}

export function kerberosProxyAuth(
  load: () => KerberosModule | Promise<KerberosModule>,
  proxyHost: string,
  platform: NodeJS.Platform = process.platform
): ProxyAuthenticator {
  let context: KerberosContext | undefined;
  const step = async (challenge: string): Promise<string> => {
    let kerberos: KerberosModule;
    try {
      kerberos = await load();
    } catch (cause) {
      throw new Error(KERBEROS_UNAVAILABLE, { cause });
    }
    try {
      // A host-based service name: GSS-API spells it with `@`, Windows with `/`.
      context ??= await kerberos.initializeClient(
        `HTTP${platform === 'win32' ? '/' : '@'}${proxyHost}`,
        { mechOID: SPNEGO }
      );
      return `Negotiate ${await context.step(challenge)}`;
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`Kerberos sign-in to the proxy ${proxyHost} failed: ${reason}`, { cause });
    }
  };
  return { first: () => step(''), next: step };
}

/** What a proxy's refusal of CONNECT means, in words the user can act on. */
export function connectRefusal(status: string, head = '', attempted = false): Error {
  if (status !== '407') {
    return new Error(`Proxy refused the connection (HTTP ${status} to CONNECT)`);
  }
  const offered = [...head.matchAll(/^proxy-authenticate:\s*([A-Za-z0-9-]+)/gim)].map((m) => m[1]);
  const accepts = offered.length > 0 ? ` (it accepts ${[...new Set(offered)].join(', ')})` : '';
  return new Error(
    `Proxy authentication required (407)${accepts}. ${
      attempted ? 'The proxy did not accept the sign-in. ' : ''
    }Check the proxy sign-in method, user name and password.`
  );
}

function headerValue(head: string, name: string): string | undefined {
  return new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, 'im').exec(head)?.[1];
}

/** The token after `scheme` in the proxy's challenge, if it sent one. */
function challengeToken(head: string, scheme: string): string | undefined {
  return new RegExp(`^proxy-authenticate:[ \\t]*${scheme}[ \\t]+([A-Za-z0-9+/]+=*)`, 'im').exec(
    head
  )?.[1];
}

/** Reads the proxy's answer without taking a byte that belongs to the tunnel. */
class AnswerReader {
  readonly #socket: Duplex;
  #buffer = Buffer.alloc(0);
  #wake: (() => void) | undefined;
  #failure: Error | undefined;

  constructor(socket: Duplex) {
    this.#socket = socket;
    socket.on('readable', this.#onReadable);
    socket.on('error', this.fail);
    socket.on('close', this.#onClose);
  }

  #onReadable = (): void => this.#wake?.();
  #onClose = (): void =>
    this.fail(new Error('Proxy closed the connection before answering CONNECT'));

  fail = (error: Error): void => {
    this.#failure ??= error;
    this.#wake?.();
  };

  /** Detach; bytes a target already sent wait for the tunnel's owner. */
  release(): void {
    this.#socket.off('readable', this.#onReadable);
    this.#socket.off('error', this.fail);
    this.#socket.off('close', this.#onClose);
    if (this.#buffer.length > 0) this.#socket.unshift(this.#buffer);
  }

  /** Wait until `parse` finds what it needs, then consume that many bytes. */
  async #take<T>(parse: (buffer: Buffer) => { value: T; end: number } | undefined): Promise<T> {
    for (;;) {
      for (let c = this.#socket.read(); c !== null; c = this.#socket.read()) {
        this.#buffer = Buffer.concat([this.#buffer, c as Buffer]);
      }
      const found = parse(this.#buffer);
      if (found) {
        this.#buffer = this.#buffer.subarray(found.end);
        return found.value;
      }
      if (this.#failure) throw this.#failure;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  head(): Promise<string> {
    return this.#take((buffer) => {
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) {
        if (buffer.length <= MAX_HEAD_BYTES) return undefined;
        throw new Error('The proxy answered CONNECT with an oversized header');
      }
      return { value: buffer.subarray(0, end).toString('latin1'), end: end + 4 };
    });
  }

  /** Read past the body of a challenge so the next answer starts cleanly. */
  async skipBody(head: string): Promise<void> {
    if (/\bchunked\b/i.test(headerValue(head, 'transfer-encoding') ?? '')) {
      for (let size = -1; size !== 0; ) {
        const line = await this.#take((buffer) => {
          const end = buffer.indexOf('\r\n');
          if (end !== -1) return { value: buffer.toString('latin1', 0, end), end: end + 2 };
          if (buffer.length > MAX_HEAD_BYTES) throw new Error('The proxy sent a malformed answer');
          return undefined;
        });
        size = Number.parseInt(line, 16);
        await this.#skip(size + 2);
      }
      return;
    }
    await this.#skip(Number(headerValue(head, 'content-length') ?? 0));
  }

  async #skip(length: number): Promise<void> {
    if (!(length >= 0 && length <= MAX_CHALLENGE_BODY_BYTES)) {
      throw new Error('The proxy sent a malformed answer');
    }
    await this.#take((buffer) =>
      buffer.length < length ? undefined : { value: undefined, end: length }
    );
  }
}

async function exchange(
  socket: Duplex,
  reader: AnswerReader,
  authority: string,
  auth: ProxyAuthenticator | undefined
): Promise<void> {
  let credential = await auth?.first();
  for (let leg = 1; ; leg++) {
    socket.write(
      `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n` +
        `${credential ? `Proxy-Authorization: ${credential}\r\n` : ''}\r\n`
    );
    const head = await reader.head();
    const status = /^HTTP\/1\.[01] (\d{3})/.exec(head)?.[1];
    if (!status) throw new Error('The proxy did not answer CONNECT with an HTTP response');
    if (status.startsWith('2')) return;

    const scheme = credential?.split(' ', 1)[0] ?? '';
    const challenge = status === '407' ? challengeToken(head, scheme) : undefined;
    if (!challenge || !auth?.next || leg === MAX_LEGS) {
      throw connectRefusal(status, head, credential !== undefined);
    }
    if (/\bclose\b/i.test(`${headerValue(head, '(?:proxy-)?connection')}`)) {
      throw new Error(
        `The proxy closed the connection during the ${scheme} sign-in, which has to finish on one connection`
      );
    }
    await reader.skipBody(head);
    credential = await auth.next(challenge);
  }
}

/**
 * Turn `socket`, a connection to an HTTP proxy that may still be opening, into a
 * tunnel to `authority` (`host:port`). On failure the socket is destroyed.
 */
export async function connectThroughHttpProxy(
  socket: Duplex,
  authority: string,
  options: { auth?: ProxyAuthenticator; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<void> {
  const { auth, signal, timeoutMs = PROXY_CONNECT_TIMEOUT_MS } = options;
  const reader = new AnswerReader(socket);
  let rejectStopped: (error: Error) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  const stop = (error: Error): void => {
    reader.fail(error);
    rejectStopped(error);
  };
  const onAbort = (): void => {
    const error = new Error('Operation cancelled.');
    error.name = 'AbortError';
    stop(error);
  };
  const timer = setTimeout(
    () => stop(new Error(`Proxy did not answer within ${timeoutMs}ms`)),
    timeoutMs
  );
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (/[\s\u0000-\u001f\u007f]/.test(authority)) throw new Error('Invalid proxy target host');
    if (signal?.aborted) onAbort();
    // A ticket lookup can hang on its own, away from the socket.
    await Promise.race([exchange(socket, reader, authority, auth), stopped]);
    reader.release();
  } catch (error) {
    socket.on('error', () => {});
    reader.release();
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** An HTTP(S) proxy as the CLI and the self-host server know it. */
export interface HttpProxyEndpoint {
  type: 'http' | 'https';
  host: string;
  port: number;
  auth?: { username: string; password: string; scheme?: ProxyAuthScheme | undefined };
}

type Dial = (options: Record<string, unknown>) => Duplex;

/** Node's dialers, passed in because `shared/` also runs where they do not exist. */
export interface TunnelDialers {
  tcp: Dial;
  tls: Dial;
  loadKerberos: () => KerberosModule | Promise<KerberosModule>;
}

export interface TunnelOptions {
  /** Options of the connection to the proxy: `lookup`, and `ca` for an `https://` one. */
  proxyConnect?: Record<string, unknown> | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

const unbracket = (host: string): string => host.replace(/^\[(.*)\]$/, '$1');

/** An IP address is not a valid SNI name. */
function tlsHost(hostname: string): { host: string; servername?: string } {
  const host = unbracket(hostname);
  return /^[\d.]+$|:/.test(host) ? { host } : { host, servername: host };
}

function endpointAuth({ auth, host }: HttpProxyEndpoint, dialers: TunnelDialers) {
  if (!auth) return undefined;
  if (auth.scheme === 'negotiate') return kerberosProxyAuth(dialers.loadKerberos, unbracket(host));
  return auth.scheme === 'ntlm'
    ? ntlmProxyAuth(auth.username, auth.password)
    : basicProxyAuth(auth.username, auth.password);
}

/** A raw connection to `hostname:port` through the proxy. */
export async function openHttpProxyTunnel(
  dialers: TunnelDialers,
  proxy: HttpProxyEndpoint,
  target: { hostname: string; port: number },
  { proxyConnect, signal, timeoutMs }: TunnelOptions = {}
): Promise<Duplex> {
  signal?.throwIfAborted();
  const dial = { ...proxyConnect, port: proxy.port };
  const socket =
    proxy.type === 'https'
      ? dialers.tls({ ALPNProtocols: ['http/1.1'], ...dial, ...tlsHost(proxy.host) })
      : dialers.tcp({ ...dial, host: unbracket(proxy.host) });
  const bare = unbracket(target.hostname);
  const auth = endpointAuth(proxy, dialers);
  await connectThroughHttpProxy(
    socket,
    `${bare.includes(':') ? `[${bare}]` : bare}:${target.port}`,
    {
      ...(auth ? { auth } : {}),
      ...(signal ? { signal } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    }
  );
  return socket;
}

/**
 * An undici `connect` function that tunnels every request. undici's `ProxyAgent`
 * knows Basic only, so NTLM and Kerberos proxies go through this.
 */
export function proxyTunnelConnector(
  dialers: TunnelDialers,
  proxy: HttpProxyEndpoint,
  {
    requestTls = {},
    h2 = false,
    ...options
  }: TunnelOptions & {
    /** TLS options for the target. */
    requestTls?: Record<string, unknown> | undefined;
    /** Prefer HTTP/2 with the target; `http:` targets then speak it without TLS. */
    h2?: boolean | undefined;
  } = {}
) {
  return (
    target: { hostname: string; port: string; protocol: string },
    callback: (error: Error | null, socket: Duplex | null) => void
  ): void => {
    const secure = target.protocol === 'https:';
    const port = Number(target.port) || (secure ? 443 : 80);
    openHttpProxyTunnel(dialers, proxy, { hostname: target.hostname, port }, options).then(
      (tunnel) => {
        if (!secure) {
          callback(null, Object.assign(tunnel, { alpnProtocol: h2 ? 'h2' : 'http/1.1' }));
          return;
        }
        const socket = dialers.tls({
          ...requestTls,
          ALPNProtocols: h2 ? ['h2', 'http/1.1'] : ['http/1.1'],
          ...tlsHost(target.hostname),
          socket: tunnel,
        });
        const timer = setTimeout(
          () => socket.destroy(new Error('The TLS handshake through the proxy timed out')),
          options.timeoutMs ?? PROXY_CONNECT_TIMEOUT_MS
        );
        const failed = (error: Error): void => {
          clearTimeout(timer);
          tunnel.destroy();
          callback(error, null);
        };
        socket.once('error', failed);
        socket.once('secureConnect', () => {
          clearTimeout(timer);
          socket.off('error', failed);
          callback(null, socket);
        });
      },
      (error: Error) => callback(error, null)
    );
  };
}
