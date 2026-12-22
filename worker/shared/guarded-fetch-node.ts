/**
 * DNS-pinned upstream fetch for the self-host Node server (never bundled into
 * the Cloudflare Worker: only `node-entry.ts` imports it, and handlers see it
 * through the injected `NodeGuardedFetch` type).
 *
 * The connection is opened through an undici dispatcher whose `connect.lookup`
 * resolves the hostname and validates every returned address at dial time
 * (`createGuardedLookup`), so the address that passed the SSRF policy is the
 * one dialed — a TTL=0 rebind between a pre-flight check and the dial no
 * longer reaches an internal host. Every call (including each redirect hop
 * the shared core follows) goes through the same dispatcher.
 *
 * With an operator env proxy (`HTTP(S)_PROXY`), proxied destinations are
 * resolved by that proxy (outside this process); `NO_PROXY` destinations are
 * dialed directly through the same guarded lookup.
 */

import { findProxyRefusal } from '@shared/protocol/abort-error';
import {
  isEnvProxyBypassed,
  isSocksProxy,
  nodeProxyEnv,
  parseProxyUrl,
  resolveNodeEnvProxy,
  usesEnvProxy,
} from '@shared/protocol/env-proxy';
import { proxyTunnelConnector } from '@shared/protocol/proxy-connect';
import { UPSTREAM_IDLE_TIMEOUTS } from '@shared/protocol/proxy-limits';
import {
  Agent,
  type buildConnector,
  type Dispatcher,
  ProxyAgent,
  fetch as undiciFetch,
} from 'undici';
import type { NodeGuardedFetch, NodeGuardedFetchOptions } from '../adapters';
import { assertNodeHostnameSafe, createGuardedLookup, isNodeDnsGuardError } from './dns-guard-node';
import { NODE_DIALERS } from './tcp-proxy-node';

export interface NodeGuardedFetchConfig {
  /** Route non-`NO_PROXY` destinations through the env HTTP(S)_PROXY. */
  envProxy?: boolean;
}

/** Statuses whose Response must have a null body. */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304]);

/** `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_HAS_EXPIRED`, … */
function isCertificateError(err: unknown): err is Error {
  const code = String((err as { code?: unknown } | undefined)?.code ?? '');
  return err instanceof Error && /CERT|^UNABLE_TO_/.test(code);
}

/**
 * What undici's `EnvHttpProxyAgent` does, except that loopback and `NO_PROXY`
 * ranges (`10.0.0.0/8`), which its own matching misses, are dialled directly.
 */
export function envProxyDispatcher(options: Agent.Options): Dispatcher {
  const direct = new Agent(options);
  const { HTTP_PROXY, HTTPS_PROXY } = nodeProxyEnv(process.env);
  // The proxy resolves the target, so the guarded `connect.lookup` stays out.
  const { connect: _direct, ...proxied } = options;
  const via = (uri: string | undefined): Dispatcher | undefined => {
    if (!uri) return undefined;
    if (isSocksProxy(uri)) return new ProxyAgent({ ...proxied, uri });
    const proxy = parseProxyUrl(uri, 'HTTP(S)_PROXY', process.env);
    // `ProxyAgent` signs in with Basic only; NTLM and Kerberos need our tunnel.
    if (proxy?.auth?.scheme) {
      const connect = proxyTunnelConnector(NODE_DIALERS, proxy, { h2: proxied.allowH2 });
      return new Agent({ ...proxied, connect: connect as unknown as buildConnector.connector });
    }
    return new ProxyAgent({ ...proxied, uri, proxyTls: { allowH2: false } });
  };
  const http = via(HTTP_PROXY);
  const https = via(HTTPS_PROXY);
  return direct.compose((dispatch) => (opts, handler) => {
    const origin = new URL(String(opts.origin));
    const proxy = origin.protocol === 'https:' ? https : http;
    return proxy && !isEnvProxyBypassed(origin, process.env)
      ? proxy.dispatch(opts, handler)
      : dispatch(opts, handler);
  });
}

export function createNodeGuardedFetch(config: NodeGuardedFetchConfig = {}): NodeGuardedFetch {
  const dispatchers = new Map<string, Dispatcher>();
  const dispatcherFor = (options: NodeGuardedFetchOptions): Dispatcher => {
    const allowLocalhost = options.allowLocalhost === true;
    const allowPrivateIPs = options.allowPrivateIPs === true;
    const allowH2 = options.http2 === true;
    const key = `${allowLocalhost}|${allowPrivateIPs}|${allowH2}`;
    let dispatcher = dispatchers.get(key);
    if (!dispatcher) {
      const agentOptions = {
        // undici's 300 s defaults would undercut a longer per-request timeout;
        // the shared core's AbortController owns the deadline.
        ...UPSTREAM_IDLE_TIMEOUTS,
        allowH2,
        connect: { lookup: createGuardedLookup({ allowLocalhost, allowPrivateIPs }) },
      };
      dispatcher = config.envProxy ? envProxyDispatcher(agentOptions) : new Agent(agentOptions);
      dispatchers.set(key, dispatcher);
    }
    return dispatcher;
  };

  return async (url, init, options) => {
    // Pre-flight: refuses literal IPs (which never reach `lookup`) and gives a
    // clear error for names; the dispatcher re-validates at dial time.
    await assertNodeHostnameSafe(new URL(url).hostname, {
      allowLocalhost: options.allowLocalhost === true,
      allowPrivateIPs: options.allowPrivateIPs === true,
      resolvedByProxy: config.envProxy === true && usesEnvProxy(new URL(url), process.env),
    });
    // undici speaks only HTTP/1.1 through a SOCKS proxy; refuse one by name.
    if (config.envProxy && options.http2) resolveNodeEnvProxy(new URL(url), process.env);
    let r: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      r = await undiciFetch(url, {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher: dispatcherFor(options),
      });
    } catch (err) {
      // undici wraps connect failures as `TypeError: fetch failed`; surface
      // the cause when it is the SSRF guard's, a refused proxy tunnel or a
      // certificate that did not verify, which the operator can act on.
      const cause = (err as { cause?: unknown }).cause;
      if (isNodeDnsGuardError(cause) || isCertificateError(cause)) throw cause;
      const refusal = findProxyRefusal(err);
      // Not undici's own error: its `AbortError` name would read as a timeout.
      if (refusal) throw new Error(refusal.message);
      throw err;
    }
    // Hand back a runtime-global Response: the shared core relies on
    // `instanceof Headers` and npm undici's classes are distinct from Node's.
    return new Response(NULL_BODY_STATUS.has(r.status) ? null : (r.body as BodyInit | null), {
      status: r.status,
      statusText: r.statusText,
      headers: new Headers([...r.headers]),
    });
  };
}
