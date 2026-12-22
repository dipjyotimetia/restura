/**
 * Per-request transport settings for the CLI HTTP executor — the CLI side of
 * the desktop app's `RequestSettings` TLS/proxy knobs (`verifySsl`, `caCert`,
 * `clientCert`, `minTlsVersion`, `cipherSuites`, `serverCipherOrder`, `proxy`).
 *
 * Each setting is either applied (a dedicated undici dispatcher for that
 * request, layered over the run's `--ca` / `--insecure` / mTLS / `--proxy`
 * flags) or the request is refused with a clear reason — never silently
 * ignored. Refused: SOCKS proxies (the CLI only speaks HTTP(S) proxies) and
 * secrets held in the desktop keychain (a client-cert passphrase or proxy
 * password the CLI cannot read).
 */

import type { EnvProxy } from '@shared/protocol/env-proxy';
import { isProxyBypassed } from '@shared/protocol/proxy-bypass';
import { validateURL } from '@shared/protocol/url-validation';
import { type SecretValue, unwrapSecret } from '@shared/secrets/secret-ref';
import type { RequestSettingsOverride } from '@shared/types';
import { isManualProxyType } from '@shared/types/security';
import { Agent, Dispatcher } from 'undici';
import { proxyDispatcher, proxyTlsOptions } from '../envProxy';
import { directDispatcher, guardedLookup, tlsConnectOptions } from '../undiciFetcher';
import type { ExecuteOptions } from './types';

type Refusal = { ok: false; error: string };

/**
 * The `lookup` the per-request proxy connection dials through: the same
 * SSRF-guarded resolution as every direct CLI connection (`guardedLookup`), so
 * a DNS name cannot re-point the proxy at an internal address after a preflight.
 */
export const guardedProxyLookup = (allowLocalhost: boolean) =>
  guardedLookup(allowLocalhost, 'Proxy host');

/**
 * A collection's own proxy host is untrusted input: an absolute-form request
 * through a "proxy" at 169.254.169.254 or an RFC1918 / loopback address would
 * reach an internal service. Literal and well-known hosts are checked here;
 * DNS names are checked again on every resolution by `guardedProxyLookup`.
 * An operator's `--proxy` flag is trusted and not checked.
 */
function proxyHostRefusal(
  host: string,
  port: number,
  allowLocalhost: boolean
): Refusal | undefined {
  const checked = validateURL(`http://${host}:${port}/`, { allowLocalhost });
  if (checked.valid) return undefined;
  return {
    ok: false,
    error: `The request's proxy host ${host} is not allowed (${checked.error}); the request was not sent. Use --proxy for an internal proxy.`,
  };
}

/** A plain or inline secret's text; a keychain handle / external ref is refused. */
function readSecret(value: SecretValue | undefined, what: string): string | undefined | Refusal {
  if (value === undefined) return undefined;
  if (typeof value === 'string' || value.kind === 'inline') return unwrapSecret(value);
  return {
    ok: false,
    error: `The ${what} is stored in the desktop keychain or an external secret store, which the CLI cannot read; the request was not sent.`,
  };
}

function isRefusal(value: unknown): value is Refusal {
  return typeof value === 'object' && value !== null && (value as Refusal).ok === false;
}

/**
 * The `tls.connect` options a request's own settings ask for (empty when it
 * sets none). `verifySsl: true` adds nothing: it is the seeded default, so the
 * run's `--insecure` still applies — only an explicit `false` relaxes checks.
 */
export function requestConnectOptions(
  settings: RequestSettingsOverride | undefined,
  ignoreWeakeningOverrides = false
): { ok: true; connect: Record<string, unknown> } | Refusal {
  const connect: Record<string, unknown> = {};
  if (!settings) return { ok: true, connect };
  // `--no-collection-tls-overrides`: the collection cannot relax verification,
  // replace the CA or change the cipher / minimum-version policy.
  if (!ignoreWeakeningOverrides) {
    if (settings.verifySsl === false) connect.rejectUnauthorized = false;
    if (settings.caCert?.pem) connect.ca = settings.caCert.pem;
  }
  const cc = settings.clientCert;
  if (cc && (cc.pfx || (cc.cert && cc.key))) {
    const passphrase = readSecret(cc.passphrase, 'client certificate passphrase');
    if (isRefusal(passphrase)) return passphrase;
    if (cc.pfx) {
      connect.pfx = Buffer.from(cc.pfx, 'base64');
    } else {
      connect.cert = cc.cert;
      connect.key = cc.key;
    }
    if (passphrase) connect.passphrase = passphrase;
  }
  if (settings.serverCipherOrder) connect.honorCipherOrder = true;
  if (!ignoreWeakeningOverrides) {
    if (settings.cipherSuites) connect.ciphers = settings.cipherSuites;
    if (settings.minTlsVersion) connect.minVersion = settings.minTlsVersion;
  }
  return { ok: true, connect };
}

/**
 * The one stderr warning for a run when a collection turns certificate
 * verification off or replaces the trusted CA without the operator passing
 * `--insecure` / `--ca`. Names the first offending request. Undefined when
 * nothing applies (or the operator opted out with `--no-collection-tls-overrides`).
 */
export function collectionTlsOverrideWarning(
  requests: ReadonlyArray<{ name: string; settings: RequestSettingsOverride | undefined }>,
  ignoreOverrides: boolean
): string | undefined {
  if (ignoreOverrides) return undefined;
  const hits = requests.filter((r) => r.settings?.verifySsl === false || !!r.settings?.caCert?.pem);
  const first = hits[0];
  if (!first) return undefined;
  const what =
    first.settings?.verifySsl === false
      ? 'disables TLS certificate verification'
      : 'replaces the trusted CA';
  const more = hits.length > 1 ? ` (and ${hits.length - 1} more)` : '';
  return (
    `[restura] WARNING: the collection's request "${first.name}"${more} ${what}. ` +
    'Pass --no-collection-tls-overrides to ignore collection-level TLS overrides.\n'
  );
}

type ProxyTarget = { ok: true; proxy: EnvProxy };

/** The request's own proxy, when it sets an enabled one with a host. */
function activeProxy(
  settings: RequestSettingsOverride | undefined
): NonNullable<RequestSettingsOverride['proxy']> | undefined {
  const proxy = settings?.proxy;
  if (!proxy?.enabled || !proxy.host) return undefined;
  // An automatic proxy names none: like the desktop app, use the run's own.
  if (!isManualProxyType(proxy.type)) return undefined;
  return proxy;
}

/** Where the request's own proxy is, or why the CLI cannot use it. */
function proxyTarget(
  proxy: NonNullable<RequestSettingsOverride['proxy']>,
  allowLocalhost: boolean
): ProxyTarget | Refusal {
  if (proxy.type === 'socks4' || proxy.type === 'socks5') {
    return {
      ok: false,
      error: `This request sets a ${proxy.type.toUpperCase()} proxy, which the CLI cannot apply (SOCKS proxies are desktop-only); the request was not sent. Use an HTTP(S) proxy or the desktop app.`,
    };
  }
  const host =
    proxy.host.includes(':') && !proxy.host.startsWith('[') ? `[${proxy.host}]` : proxy.host;
  const refusal = proxyHostRefusal(host, proxy.port, allowLocalhost);
  if (refusal) return refusal;
  const endpoint: EnvProxy = {
    type: proxy.type === 'https' ? 'https' : 'http',
    host,
    port: proxy.port,
  };
  const { username = '', scheme } = proxy.auth ?? {};
  if (scheme === 'negotiate') {
    return { ok: true, proxy: { ...endpoint, auth: { username: '', password: '', scheme } } };
  }
  if (!username) return { ok: true, proxy: endpoint };
  const password = readSecret(proxy.auth?.password, 'proxy password');
  if (isRefusal(password)) return password;
  return { ok: true, proxy: { ...endpoint, auth: { username, password: password ?? '', scheme } } };
}

function hostnameOf(url: string | URL | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(String(url)).hostname;
  } catch {
    return undefined;
  }
}

/** How one hop is sent: through the request's proxy or not, with its own cert / CA or not. */
export interface HopRoute {
  proxied: boolean;
  /** The hop is on the request URL's origin (or nothing host-scoped applies). */
  initialOrigin: boolean;
}

interface HopRoutingOptions {
  initialOrigin: string;
  /** The request's own proxy applies at all (an enabled one with a host). */
  proxyActive: boolean;
  bypassList: readonly string[];
  /** The request sets a client certificate or CA (scoped to its origin). */
  hostScopedTls: boolean;
  make: (route: HopRoute) => Dispatcher | Refusal;
}

/**
 * Routes each dispatch by its origin, because the shared redirect follower
 * sends every hop through the same fetcher (and so this dispatcher):
 *  - a host on the request proxy's bypass list goes direct, any other host
 *    through the proxy — so a bypassed host that redirects to an external one
 *    still uses the proxy;
 *  - the request's own client certificate / CA belong to the origin it names
 *    and are not presented to a redirect target on another origin.
 * The desktop app selects proxy, certificate and CA per hop the same way.
 * Each route's dispatcher is built on first use; a proxy the CLI cannot use
 * fails the hop that needs it.
 */
export class HopRoutingDispatcher extends Dispatcher {
  readonly #byRoute = new Map<string, Dispatcher>();
  readonly #options: HopRoutingOptions;

  constructor(options: HopRoutingOptions) {
    super();
    this.#options = options;
  }

  /** Whether a request to `url` goes through the request's own proxy. */
  routesThroughProxy(url: string | URL): boolean {
    if (!this.#options.proxyActive) return false;
    const host = hostnameOf(url);
    return host === undefined || !isProxyBypassed(host, this.#options.bypassList);
  }

  routeFor(url: string | URL): HopRoute {
    let origin: string | undefined;
    try {
      origin = new URL(String(url)).origin;
    } catch {
      origin = undefined;
    }
    return {
      proxied: this.routesThroughProxy(url),
      initialOrigin: !this.#options.hostScopedTls || origin === this.#options.initialOrigin,
    };
  }

  /** The dispatcher a request to `url` goes through (built once per route). */
  dispatcherFor(url: string | URL): Dispatcher {
    const route = this.routeFor(url);
    const key = `${route.proxied}:${route.initialOrigin}`;
    let dispatcher = this.#byRoute.get(key);
    if (!dispatcher) {
      const made = this.#options.make(route);
      // Thrown from dispatch, undici rejects that request with this error.
      if (isRefusal(made)) throw new Error(made.error);
      dispatcher = made;
      this.#byRoute.set(key, dispatcher);
    }
    return dispatcher;
  }

  override dispatch(
    options: Dispatcher.DispatchOptions,
    handler: Dispatcher.DispatchHandler
  ): boolean {
    return this.dispatcherFor(options.origin ?? '').dispatch(options, handler);
  }

  override close(): Promise<void>;
  override close(callback: () => void): void;
  override close(callback?: () => void): Promise<void> | void {
    const done = Promise.all([...this.#byRoute.values()].map((d) => d.close())).then(
      () => undefined
    );
    if (!callback) return done;
    void done.then(callback, callback);
  }

  override destroy(): Promise<void>;
  override destroy(err: Error | null): Promise<void>;
  override destroy(callback: () => void): void;
  override destroy(err: Error | null, callback: () => void): void;
  override destroy(
    errOrCallback?: Error | null | (() => void),
    callback?: () => void
  ): Promise<void> | void {
    const err = typeof errOrCallback === 'function' ? null : (errOrCallback ?? null);
    const cb = typeof errOrCallback === 'function' ? errOrCallback : callback;
    const done = Promise.all([...this.#byRoute.values()].map((d) => d.destroy(err))).then(
      () => undefined
    );
    if (!cb) return done;
    void done.then(cb, cb);
  }
}

/**
 * A saved client certificate the CLI cannot present (no `.pfx`, no PEM key).
 * A bare `{format}` stub counts: it is what a desktop PFX certificate becomes
 * once web / self-host drop its key material, and what turning on per-request
 * mTLS without picking a file saves. Clearing a certificate removes
 * `clientCert` entirely, so a stub always means mTLS was asked for.
 */
export function isKeylessClientCert(settings: RequestSettingsOverride | undefined): boolean {
  const cc = settings?.clientCert;
  if (!cc || typeof cc !== 'object') return false;
  return !cc.pfx && !(cc.cert && cc.key);
}

/**
 * A saved client certificate without usable private material (no `.pfx`, or a
 * PEM cert without its key) cannot be presented. That is the shape of every
 * certificate saved outside the desktop app, which never stores the key
 * (ADR-0007). Computed once before anything is sent, like
 * {@link collectionTlsOverrideWarning}, so it reaches stderr ahead of the live
 * dashboard and reporters, and names the requests it affects.
 *
 * Deliberately a warning, not a refusal: a keyless cert is the normal shape of
 * a collection saved on web or self-host, and many servers make mTLS optional,
 * so refusing would break runs that work. The request still goes out without
 * mTLS; a server that requires it rejects the handshake, which the run reports.
 * `--client-cert` / `--client-key` supply a certificate for the whole run.
 */
export function keylessClientCertWarning(
  requests: ReadonlyArray<{ name: string; settings: RequestSettingsOverride | undefined }>,
  runTls: ExecuteOptions['tls']
): string | undefined {
  if (runTls?.cert && runTls.key) return undefined;
  const hits = requests.filter((r) => isKeylessClientCert(r.settings));
  const first = hits[0];
  if (!first) return undefined;
  const more = hits.length > 1 ? ` (and ${hits.length - 1} more)` : '';
  return (
    `[restura] WARNING: the saved client certificate on request "${first.name}"${more} has no ` +
    'private key (only the desktop app stores one), so it is sent without mTLS. ' +
    'Pass --client-cert and --client-key to present a certificate.\n'
  );
}

/** The request's settings minus its origin-scoped client certificate and CA. */
function withoutHostScopedTls(
  settings: RequestSettingsOverride | undefined
): RequestSettingsOverride | undefined {
  if (!settings) return settings;
  const { clientCert: _clientCert, caCert: _caCert, ...rest } = settings;
  return rest;
}

/**
 * A dispatcher for this request when its settings need one (the caller closes
 * it once the response is read), `undefined` to use the run's transport, or a
 * refusal. The request's TLS options layer over the run's TLS flags; its own
 * proxy replaces `--proxy` / the `HTTP(S)_PROXY` env vars, and a host on its
 * bypass list connects directly.
 */
export function requestDispatcher(
  settings: RequestSettingsOverride | undefined,
  url: string,
  opts: Pick<
    ExecuteOptions,
    'tls' | 'proxy' | 'allowLocalhost' | 'allowPrivateIps' | 'ignoreCollectionTlsOverrides'
  >
): { ok: true; dispatcher?: Dispatcher } | Refusal {
  const ignoreOverrides = opts.ignoreCollectionTlsOverrides === true;
  const tls = requestConnectOptions(settings, ignoreOverrides);
  if (!tls.ok) return tls;
  let initial: URL | undefined;
  try {
    initial = new URL(url);
  } catch {
    initial = undefined;
  }
  // An unparseable URL fails in the shared core; no proxy decision to make.
  const proxy = initial === undefined ? undefined : activeProxy(settings);
  if (Object.keys(tls.connect).length === 0 && !proxy) return { ok: true };

  // The request's client certificate / CA are for the origin it names; a
  // redirect to another origin connects without them (run-level flags stay).
  const hostScopedTls = initial !== undefined && !!(settings?.clientCert || settings?.caCert);
  const otherOriginTls = hostScopedTls
    ? requestConnectOptions(withoutHostScopedTls(settings), ignoreOverrides)
    : tls;
  if (!otherOriginTls.ok) return otherOriginTls;

  const connectFor = (initialOrigin: boolean): Record<string, unknown> => ({
    ...tlsConnectOptions(opts.tls),
    ...(initialOrigin ? tls.connect : otherOriginTls.connect),
  });
  // Direct: the target dials through the SSRF-guarded lookup.
  const direct = (connect: Record<string, unknown>): Dispatcher =>
    new Agent({
      connect: {
        ...connect,
        lookup: guardedLookup(opts.allowLocalhost, 'Host', opts.allowPrivateIps === true),
      },
    });
  const viaProxy = (
    connect: Record<string, unknown>,
    proxy: string | EnvProxy,
    own = true
  ): Dispatcher =>
    proxyDispatcher(proxy, {
      // The collection's proxy host dials through the SSRF-guarded lookup.
      proxyConnect: {
        ...proxyTlsOptions(connect.ca),
        ...(own ? { lookup: guardedProxyLookup(opts.allowLocalhost) } : {}),
      },
      ...(Object.keys(connect).length > 0 ? { requestTls: connect } : {}),
    });

  const bypassList = (proxy?.bypassList ?? []).filter((entry) => entry.trim() !== '');
  const initialBypassed = !!proxy && isProxyBypassed(initial?.hostname ?? '', bypassList);
  // Refuse up front unless the first hop goes direct; then a later hop that
  // needs the proxy fails on its own (HopRoutingDispatcher).
  const target = proxy && !initialBypassed ? proxyTarget(proxy, opts.allowLocalhost) : undefined;
  if (target && !target.ok) return target;

  const make = (route: HopRoute): Dispatcher | Refusal => {
    const connect = connectFor(route.initialOrigin);
    // No proxy of its own: the run's --proxy, else the env proxy or a direct dial.
    if (!proxy)
      return opts.proxy
        ? viaProxy(connect, opts.proxy, false)
        : directDispatcher(connect, opts.allowLocalhost, opts.allowPrivateIps === true);
    if (!route.proxied) return direct(connect);
    const resolved = target ?? proxyTarget(proxy, opts.allowLocalhost);
    return resolved.ok ? viaProxy(connect, resolved.proxy) : resolved;
  };

  // One route for every hop: a plain dispatcher, as before.
  if (!hostScopedTls && bypassList.length === 0) {
    const single = make({ proxied: !!proxy, initialOrigin: true });
    return isRefusal(single) ? single : { ok: true, dispatcher: single };
  }
  return {
    ok: true,
    dispatcher: new HopRoutingDispatcher({
      initialOrigin: initial?.origin ?? '',
      proxyActive: !!proxy,
      bypassList,
      hostScopedTls,
      make,
    }),
  };
}
