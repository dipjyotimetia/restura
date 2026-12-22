import type { createConnection, Socket } from 'node:net';
import * as tls from 'node:tls';
import {
  type EnvProxy,
  isEnvProxyBypassed,
  nodeProxyEnv,
  parseProxyUrl,
  usesSocksEnvProxy,
} from '@shared/protocol/env-proxy';
import { Agent, Client, type Dispatcher, EnvHttpProxyAgent } from 'undici';

/** An `HTTP(S)_PROXY` variable is set, so connections may go through a proxy. */
export function envProxyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.HTTP_PROXY || env.http_proxy || env.HTTPS_PROXY || env.https_proxy);
}

/**
 * TLS options for the hop to an `https://` proxy. `--ca` is added to the default
 * roots, since it may be the company CA that signed the proxy or only the
 * target's. `--insecure` and the client certificate are for the target.
 */
export function proxyTlsOptions(ca: unknown): { ca?: string[] } {
  return typeof ca === 'string' ? { ca: [...tls.getCACertificates('default'), ca] } : {};
}

/**
 * The run's dispatcher when `HTTP(S)_PROXY` is set: `connect` (TLS options and
 * the guarded lookup) applies to the target on either route. Loopback targets
 * and `NO_PROXY` ranges (`10.0.0.0/8`), which undici's own matching misses,
 * connect directly.
 */
export function envProxyDispatcher(
  connect: Record<string, unknown>,
  options: Agent.Options & { proxyTunnel?: boolean; useH2c?: boolean } = {}
): Dispatcher {
  const direct = new Agent({ ...options, connect });
  const { HTTP_PROXY, HTTPS_PROXY } = nodeProxyEnv(process.env);
  const proxied = new EnvHttpProxyAgent({
    ...options,
    ...(HTTP_PROXY ? { httpProxy: HTTP_PROXY } : {}),
    ...(HTTPS_PROXY ? { httpsProxy: HTTPS_PROXY } : {}),
    connect,
    ...(usesSocksEnvProxy(process.env)
      ? {}
      : { proxyTls: { ...proxyTlsOptions(connect.ca), allowH2: false } }),
  });
  return proxied.compose(
    (dispatch) => (opts, handler) =>
      isEnvProxyBypassed(new URL(String(opts.origin)), process.env)
        ? direct.dispatch(opts, handler)
        : dispatch(opts, handler)
  );
}

async function openTunnel(
  proxy: EnvProxy,
  target: URL,
  tlsOptions: Record<string, unknown>,
  timeoutMs: number
): Promise<tls.TLSSocket | Socket> {
  const secure = target.protocol === 'wss:' || target.protocol === 'https:';
  const authority = `${target.hostname}:${target.port || (secure ? 443 : 80)}`;
  const token = proxy.auth
    ? `Basic ${Buffer.from(`${proxy.auth.username}:${proxy.auth.password}`).toString('base64')}`
    : undefined;
  const client = new Client(`${proxy.type}://${proxy.host}:${proxy.port}`, {
    connect: { timeout: timeoutMs, allowH2: false, ...proxyTlsOptions(tlsOptions.ca) },
  });
  const { statusCode, socket } = await client
    .connect({
      path: authority,
      headers: { host: authority, ...(token ? { 'proxy-authorization': token } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    })
    .catch((error: unknown) => {
      void client.destroy();
      throw error;
    });
  if (statusCode !== 200) {
    socket.on('error', () => {}).destroy();
    // undici's wording, so every CLI executor reports a refused tunnel alike.
    throw new Error(`Proxy response (${statusCode}) !== 200 when HTTP Tunneling`);
  }
  const stream = socket as Socket;
  if (!secure) return stream;
  const host = target.hostname.replace(/^\[(.*)\]$/, '$1');
  return tls.connect({
    ALPNProtocols: ['http/1.1'],
    ...tlsOptions,
    socket: stream,
    host,
    // An IP address is not a valid SNI name.
    ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }),
  });
}

/**
 * A `createConnection` for `ws`, which knows nothing about proxies: every
 * connection is a CONNECT tunnel to `target` through `proxy`.
 */
export function proxiedConnection(
  proxy: EnvProxy,
  target: URL,
  tlsOptions: Record<string, unknown>,
  timeoutMs: number
): typeof createConnection {
  return ((
    { timeout }: { timeout?: number },
    callback: (error: Error | null, socket?: unknown) => void
  ): undefined => {
    openTunnel(proxy, target, tlsOptions, timeoutMs).then(
      (socket) => {
        // `ws`'s handshakeTimeout relies on the socket's idle timer.
        if (timeout) socket.setTimeout(timeout);
        callback(null, socket);
      },
      (error: Error) => callback(error)
    );
    return undefined;
  }) as unknown as typeof createConnection;
}

/** `--proxy` as an endpoint; throws on a URL that is not an HTTP(S) proxy. */
export function explicitProxy(proxy: string): EnvProxy {
  const parsed = parseProxyUrl(proxy, '--proxy');
  if (!parsed) throw new Error('--proxy is not a valid proxy URL');
  return parsed;
}
