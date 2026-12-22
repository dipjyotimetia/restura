import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { createRequire } from 'node:module';
import {
  connect as connectTcp,
  type createConnection,
  type Socket,
  type TcpNetConnectOpts,
} from 'node:net';
import * as tls from 'node:tls';
import {
  type EnvProxy,
  isEnvProxyBypassed,
  isSocksProxy,
  nodeProxyEnv,
  parseProxyUrl,
  resolveNodeEnvProxy,
} from '@shared/protocol/env-proxy';
import {
  type KerberosModule,
  openHttpProxyTunnel,
  PROXY_CONNECT_TIMEOUT_MS,
  proxyTunnelConnector,
  type TunnelDialers,
  type TunnelOptions,
} from '@shared/protocol/proxy-connect';
import { Agent, type buildConnector, Dispatcher, ProxyAgent } from 'undici';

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

const requireOptional = createRequire(import.meta.url);

const DIALERS: TunnelDialers = {
  tcp: (options) => connectTcp(options as unknown as TcpNetConnectOpts),
  tls: (options) => tls.connect(options as tls.ConnectionOptions),
  // Not a dependency of the CLI: only a Kerberos proxy needs this native module.
  loadKerberos: () => requireOptional('kerberos') as KerberosModule,
};

/**
 * A dispatcher that sends everything through `proxy`. undici's own `ProxyAgent`
 * signs in with Basic only; for NTLM and Kerberos every request tunnels instead.
 */
export function proxyDispatcher(
  proxy: string | EnvProxy,
  {
    requestTls,
    proxyConnect,
    ...options
  }: Agent.Options & {
    proxyTunnel?: boolean;
    useH2c?: boolean;
    /** TLS options for the target. */
    requestTls?: Record<string, unknown> | undefined;
    /** Options of the connection to the proxy itself. */
    proxyConnect?: Record<string, unknown> | undefined;
  }
): Dispatcher {
  const endpoint = typeof proxy === 'string' ? explicitProxy(proxy) : proxy;
  if ((endpoint.auth?.scheme ?? 'basic') !== 'basic') {
    const connect = proxyTunnelConnector(DIALERS, endpoint, {
      requestTls,
      proxyConnect,
      h2: options.allowH2,
    });
    return new Agent({ ...options, connect: connect as unknown as buildConnector.connector });
  }
  const { host, port, type, auth } = endpoint;
  return new ProxyAgent({
    ...options,
    uri: `${type}://${host}:${port}`,
    ...(auth ? { token: basicToken(auth) } : {}),
    proxyTls: { ...proxyConnect, allowH2: false },
    ...(requestTls ? { requestTls: requestTls as ProxyAgent.Options['requestTls'] } : {}),
  });
}

function basicToken({ username, password }: NonNullable<EnvProxy['auth']>): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

/**
 * The run's dispatcher when `HTTP(S)_PROXY` is set: `connect` (TLS options and
 * the guarded lookup) applies to the target on either route. Loopback targets
 * and `NO_PROXY` ranges (`10.0.0.0/8`), which undici's own `EnvHttpProxyAgent`
 * misses, connect directly.
 */
export function envProxyDispatcher(
  connect: Record<string, unknown> = {},
  options: Agent.Options & { proxyTunnel?: boolean; useH2c?: boolean } = {}
): Dispatcher {
  const direct = new Agent({ ...options, connect });
  const { HTTP_PROXY, HTTPS_PROXY } = nodeProxyEnv(process.env);
  const { lookup: _guarded, ...requestTls } = connect;
  const via = (uri: string | undefined): Dispatcher | undefined => {
    if (!uri) return undefined;
    if (isSocksProxy(uri)) return socksDispatcher(uri, requestTls, options);
    return proxyDispatcher(uri, {
      ...options,
      requestTls,
      proxyConnect: proxyTlsOptions(connect.ca),
    });
  };
  return new EnvProxyDispatcher(direct, via(HTTP_PROXY), via(HTTPS_PROXY));
}

/** undici opens TLS to a SOCKS proxy when given any `proxyTls`, so it gets none. */
function socksDispatcher(
  uri: string,
  requestTls: Record<string, unknown>,
  options: Agent.Options
): Dispatcher {
  return new ProxyAgent({
    ...options,
    uri,
    requestTls: requestTls as ProxyAgent.Options['requestTls'],
  });
}

/** Routes each request, and closes every route: per-request dispatchers are closed after use. */
class EnvProxyDispatcher extends Dispatcher {
  readonly #direct: Dispatcher;
  readonly #http: Dispatcher | undefined;
  readonly #https: Dispatcher | undefined;

  constructor(direct: Dispatcher, http?: Dispatcher, https?: Dispatcher) {
    super();
    this.#direct = direct;
    this.#http = http;
    this.#https = https;
  }

  override dispatch(...[opts, handler]: Parameters<Dispatcher['dispatch']>): boolean {
    const origin = new URL(String(opts.origin));
    const proxy = origin.protocol === 'https:' ? this.#https : this.#http;
    const route = proxy && !isEnvProxyBypassed(origin, process.env) ? proxy : this.#direct;
    return route.dispatch(opts, handler);
  }

  override async close(): Promise<void> {
    await Promise.all([this.#direct.close(), this.#http?.close(), this.#https?.close()]);
  }

  override async destroy(): Promise<void> {
    await Promise.all([this.#direct.destroy(), this.#http?.destroy(), this.#https?.destroy()]);
  }
}

/** A raw connection to `hostname:port` through the proxy. */
export async function openProxyTunnel(
  proxy: EnvProxy,
  target: { hostname: string; port: number },
  options: TunnelOptions = {}
): Promise<Socket> {
  return (await openHttpProxyTunnel(DIALERS, proxy, target, options)) as Socket;
}

async function openTunnel(
  proxy: EnvProxy,
  target: URL,
  tlsOptions: Record<string, unknown>,
  timeoutMs: number
): Promise<tls.TLSSocket | Socket> {
  const secure = target.protocol === 'wss:' || target.protocol === 'https:';
  const port = Number(target.port) || (secure ? 443 : 80);
  const stream = await openProxyTunnel(
    proxy,
    { hostname: target.hostname, port },
    { timeoutMs, proxyConnect: proxyTlsOptions(tlsOptions.ca) }
  );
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

/**
 * An `http(s).Agent` for an official SDK, which opens its own connections: each
 * goes through the env proxy that applies to its host, or directly with `options`.
 */
export function envProxyAgent(
  protocol: 'http:' | 'https:' = 'https:',
  options: HttpsAgent['options'] = {}
): HttpAgent {
  const agent = protocol === 'https:' ? new HttpsAgent(options) : new HttpAgent(options);
  const direct = agent.createConnection.bind(agent);
  agent.createConnection = ((dial, callback) => {
    try {
      const { host, port } = dial as { host: string; port?: number };
      const target = new URL(
        `${protocol}//${host.includes(':') ? `[${host}]` : host}${port ? `:${port}` : ''}`
      );
      const proxy = resolveNodeEnvProxy(target, process.env);
      if (!proxy) return direct(dial, callback);
      proxiedConnection(
        proxy,
        target,
        {},
        PROXY_CONNECT_TIMEOUT_MS
      )(dial as never, callback as never);
    } catch (error) {
      callback?.(error as Error, undefined as never);
    }
    return undefined;
  }) as typeof agent.createConnection;
  return agent;
}

/**
 * Options that send an AWS credential provider's own calls (STS, SSO) through
 * the environment's proxy. Both keys: a profile with a web identity ignores
 * `clientConfig`, and the others prefer it.
 */
export function awsSignInOptions() {
  const clientConfig = { requestHandler: { httpsAgent: envProxyAgent() as HttpsAgent } };
  return { clientConfig, parentClientConfig: clientConfig };
}

/** A proxy URL as an endpoint; throws on a URL that is not an HTTP(S) proxy. */
export function explicitProxy(proxy: string, source = '--proxy'): EnvProxy {
  const parsed = parseProxyUrl(proxy, source, process.env);
  if (!parsed) throw new Error(`${source} is not a valid proxy URL`);
  return parsed;
}
