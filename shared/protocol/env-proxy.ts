/**
 * Resolves the standard `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` environment
 * variables into an upstream proxy for a given target URL. Used as a fallback
 * by every Node backend when no explicit proxy is configured (desktop Settings,
 * CLI `--proxy`). Mirrors curl / undici `EnvHttpProxyAgent` semantics so Restura
 * behaves like every other CLI behind a corporate proxy:
 *   - `https:` (and `wss:` / `grpcs:`) targets use `HTTPS_PROXY` (then `https_proxy`); `http:` targets
 *     use `HTTP_PROXY` (then `http_proxy`). Lowercase wins only if the
 *     uppercase form is unset.
 *   - `NO_PROXY` (then `no_proxy`) is a comma/space-separated suffix list. A
 *     bare `*` disables proxying entirely; an entry may carry an optional
 *     `:port` that must match; a leading dot or `*.` is optional —
 *     `example.com` matches `example.com` and any subdomain. IPv4 ranges
 *     (`10.0.0.0/8`) and IPv6 literals match too.
 *
 * `RESTURA_PROXY_AUTH` (`basic`, `ntlm` or `negotiate`) names the sign-in method,
 * which a proxy URL has no place for.
 *
 * Caveat: GUI-launched desktop apps on macOS/Windows do NOT inherit shell env
 * vars, so this mainly helps terminal- or MDM-launched instances. The explicit
 * in-app proxy config always takes precedence over these vars.
 */

import { PROXY_AUTH_SCHEMES, type ProxyAuthScheme } from '../types/security';
import { matchesIpv4Cidr } from './proxy-bypass';
import { isLoopbackAddress } from './url-validation';

export type ProxyEnv = Readonly<Record<string, string | undefined>>;

export interface EnvProxy {
  type: 'http' | 'https';
  host: string;
  port: number;
  auth?: { username: string; password: string; scheme?: ProxyAuthScheme | undefined };
}

/**
 * Returns true when `hostname[:port]` matches a `NO_PROXY` entry and should
 * therefore bypass the proxy. A bare `*` matches everything.
 */
export function matchesNoProxy(
  hostname: string,
  port: number,
  noProxy: string | undefined
): boolean {
  if (!noProxy) return false;
  const host = hostname
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/(.)\.$/, '$1');
  for (const raw of noProxy.split(/[,\s]+/)) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    // `host:port` / `[v6]:port`; a bare IPv6 literal has several colons and no port.
    const withPort = /^(\[.+\]|[^:]+):(\d+)$/.exec(entry);
    if (withPort && withPort[2] !== String(port)) continue;
    const pattern = (withPort?.[1] ?? entry)
      .replace(/^\[(.*)\]$/, '$1')
      .replace(/^\*?\.(?=.)/, '')
      .replace(/(.)\.$/, '$1');
    if (pattern === '*') return true;
    if (host === pattern || host.endsWith(`.${pattern}`)) return true;
    if (matchesIpv4Cidr(host, pattern)) return true;
  }
  return false;
}

/** Percent-decoding that keeps a password holding a literal `%` instead of throwing. */
function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const TLS_SCHEMES = new Set(['https:', 'wss:', 'grpcs:']);

/**
 * Resolve the env-var proxy for `target`, or `undefined` when no proxy applies
 * (var unset, target bypassed by `NO_PROXY`, or the proxy URL is malformed).
 */
export function resolveEnvProxy(target: URL, env: ProxyEnv): EnvProxy | undefined {
  const isHttps = TLS_SCHEMES.has(target.protocol);
  const raw = isHttps ? env.HTTPS_PROXY || env.https_proxy : env.HTTP_PROXY || env.http_proxy;
  if (!raw) return undefined;

  const targetPort = target.port ? Number(target.port) : isHttps ? 443 : 80;
  if (matchesNoProxy(target.hostname, targetPort, env.NO_PROXY || env.no_proxy)) {
    return undefined;
  }

  return parseProxyUrl(raw, isHttps ? 'HTTPS_PROXY' : 'HTTP_PROXY', env);
}

/** The sign-in method `RESTURA_PROXY_AUTH` asks for. */
export function proxyAuthScheme(env: ProxyEnv): ProxyAuthScheme {
  const value = env.RESTURA_PROXY_AUTH?.trim().toLowerCase() || 'basic';
  const scheme = PROXY_AUTH_SCHEMES.find((name) => name === value);
  if (!scheme) {
    throw new Error(`RESTURA_PROXY_AUTH must be one of ${PROXY_AUTH_SCHEMES.join(', ')}`);
  }
  return scheme;
}

/** `source` names where the URL came from; a malformed URL gives `undefined`. */
export function parseProxyUrl(raw: string, source: string, env: ProxyEnv): EnvProxy | undefined {
  let proxyUrl: URL;
  try {
    proxyUrl = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    return undefined;
  }

  // Only HTTP(S) proxies speak CONNECT. Fail loudly rather than tunnelling
  // through e.g. a SOCKS port as if it were HTTP, or silently going direct.
  // The message names only the scheme and variable — never the URL (credentials).
  if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') {
    throw new Error(
      `Unsupported proxy scheme "${proxyUrl.protocol}" in ${source}: only http:// and https:// ` +
        'proxies are supported here. Configure a SOCKS proxy in the desktop app Settings, or ' +
        'exclude this host with NO_PROXY.'
    );
  }

  const type = proxyUrl.protocol === 'https:' ? 'https' : 'http';
  const result: EnvProxy = {
    type,
    host: proxyUrl.hostname,
    port: proxyUrl.port ? Number(proxyUrl.port) : type === 'https' ? 443 : 80,
  };
  if (proxyUrl.username) {
    result.auth = {
      username: decodeCredential(proxyUrl.username),
      password: decodeCredential(proxyUrl.password),
    };
  }
  const scheme = proxyAuthScheme(env);
  if (scheme !== 'basic') {
    result.auth = { ...(result.auth ?? { username: '', password: '' }), scheme };
  }
  return result;
}

/**
 * The variables in undici's order (lowercase first, HTTPS falling back to HTTP),
 * except that an empty one counts as unset.
 */
export function nodeProxyEnv(
  env: ProxyEnv
): Record<'HTTP_PROXY' | 'HTTPS_PROXY' | 'NO_PROXY' | 'RESTURA_PROXY_AUTH', string | undefined> {
  const httpProxy = env.http_proxy || env.HTTP_PROXY;
  return {
    HTTP_PROXY: httpProxy,
    HTTPS_PROXY: env.https_proxy || env.HTTPS_PROXY || httpProxy,
    NO_PROXY: env.no_proxy || env.NO_PROXY,
    RESTURA_PROXY_AUTH: env.RESTURA_PROXY_AUTH,
  };
}

/** undici opens TLS to a SOCKS proxy when given any `proxyTls`, so it must get none. */
export function isSocksProxy(proxyUrl: string): boolean {
  return /^socks/i.test(proxyUrl);
}

/**
 * Whether `target` is dialled directly although an env proxy is set: loopback
 * (a remote proxy cannot reach this machine), or a `NO_PROXY` match, including
 * the address ranges undici's own matching ignores.
 */
export function isEnvProxyBypassed(target: URL, env: ProxyEnv): boolean {
  const port = target.port ? Number(target.port) : TLS_SCHEMES.has(target.protocol) ? 443 : 80;
  return (
    isLoopbackAddress(target.hostname) ||
    matchesNoProxy(target.hostname, port, nodeProxyEnv(env).NO_PROXY)
  );
}

/**
 * Whether undici's env proxy agent sends `target` to a proxy, of any scheme it
 * speaks (SOCKS5 included).
 */
export function usesEnvProxy(target: URL, env: ProxyEnv): boolean {
  if (isEnvProxyBypassed(target, env)) return false;
  const { HTTP_PROXY, HTTPS_PROXY } = nodeProxyEnv(env);
  return Boolean(TLS_SCHEMES.has(target.protocol) ? HTTPS_PROXY : HTTP_PROXY);
}

/** The proxy for a connection the CLI or self-host server opens without undici. Throws on a SOCKS proxy. */
export function resolveNodeEnvProxy(target: URL, env: ProxyEnv): EnvProxy | undefined {
  return isEnvProxyBypassed(target, env) ? undefined : resolveEnvProxy(target, nodeProxyEnv(env));
}
