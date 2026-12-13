/**
 * DNS-pinning helper. Solves the TTL=0 rebind window that
 * `assertUrlHostnameSafe` alone can't close: resolve once, validate every
 * returned record, then hand callers a pre-pinned IP + a Node `lookup`
 * function that always returns it.
 *
 * Callers must pass `servername`/`host` separately so SNI + Host header still
 * point at the original hostname (TLS certificate validation + HTTP routing).
 *
 * For transports with a Node `lookup` hook (undici, `ws`, `http.request`),
 * `createPinnedLookup(host, ip)` is a drop-in. For fetch-based handlers,
 * `createPinnedFetch(host, ip)` wraps undici with the same lookup hook so the
 * underlying connect uses the pinned IP regardless of TTL.
 *
 * gRPC (`@grpc/grpc-js`) has no Node `lookup` hook, but `grpc-handler.ts` pins
 * it a different way: it resolves+validates here and dials the IP literal with
 * `grpc.default_authority` / `grpc.ssl_target_name_override` set to the original
 * host (see `computeGrpcDial`). Kafka (`@platformatic/kafka`) resolves inside its
 * C++ binding and still gets `assertUrlHostnameSafe()` immediately before connect
 * (narrowing the rebind window) but isn't fully pinned. See ADR-0006.
 */

import type * as dns from 'node:dns';

import type { LookupAddress } from 'node:dns';
import * as net from 'node:net';
import {
  assertResolvedAddressAllowed,
  isCloudMetadataHost,
  isPrivateAddress,
} from '@shared/protocol/url-validation';
import { Agent, type RequestInit as UndiciRequestInit, fetch as undiciFetch } from 'undici';
import { assertHostnameSafe, type DnsGuardOptions, unbracketHost } from './dns-guard';

export interface SafeAddress {
  /** The original hostname — keep using this for SNI + Host header. */
  host: string;
  /** The validated IPv4 or IPv6 literal the connector should dial. */
  ip: string;
  port: number;
  family: 4 | 6;
}

export interface ResolveOptions extends DnsGuardOptions {
  /** Default port for the scheme (80 / 443) when the URL omits it. */
  defaultPort?: number;
  /**
   * Pick the first record of this family when the name resolves to both. Every
   * record is still validated first, so this only chooses among allowed ones.
   */
  preferFamily?: 4 | 6;
}

/**
 * Resolve a URL once, validate every returned record via the shared SSRF
 * policy (any disallowed record throws), then return the first record (of
 * `preferFamily`, when set).
 * Fails closed: a single bad record rejects the whole resolution rather
 * than silently picking a passing sibling.
 */
export async function resolveSafeAddress(
  url: string,
  options: ResolveOptions
): Promise<SafeAddress> {
  const parsed = new URL(url);
  // URL.hostname brackets IPv6 literals; net.isIP and the SSRF checks need
  // them bare. The returned `host` is the bare literal (callers already skip
  // SNI for IP literals, and Node never calls `lookup` for one).
  const host = unbracketHost(parsed.hostname);
  const port = parsed.port
    ? parseInt(parsed.port, 10)
    : (options.defaultPort ??
      (parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 : 80));

  // Cloud-metadata endpoints are never a legitimate target — block them up front
  // even for transports that allow private IPs (ws/socket.io/mcp), since those
  // paths don't run the string-level `validateURL` policy.
  if (isCloudMetadataHost(host)) {
    throw new Error(`Refusing to connect to cloud metadata endpoint: ${host}`);
  }

  if (options.localRuntime) {
    // Local-runtime kinds: literals and resolved hostnames share one address
    // policy (assertHostnameSafe).
    const records = await assertHostnameSafe(host, options);
    const chosen = records[0];
    if (!chosen) throw new Error(`DNS resolution returned no records for ${host}`);
    return { host, ip: chosen.address, port, family: chosen.family === 6 ? 6 : 4 };
  }
  // Literal IPs short-circuit DNS entirely. Validate per the shared policy
  // (the same call assertHostnameSafe makes internally). The literal-host
  // carve-out for private addresses applies when the caller permits localhost
  // (local AI runtimes, user-typed lab targets) OR opts into private IPs via
  // the network policy — a cloud caller passing both false must not reach an
  // RFC1918/loopback literal. Cloud-metadata stays blocked inside the assertion.
  if (net.isIP(host) !== 0) {
    assertResolvedAddressAllowed(host, host, {
      allowLocalhost: options.allowLocalhost,
      allowPrivateLiteralHost:
        isPrivateAddress(host) &&
        (options.allowLocalhost === true || options.allowPrivateIPs === true),
      // Loopback is gated on allowLocalhost, so enabling "allow private IPs"
      // can't silently re-open a literal 127.0.0.1/::1 target.
      loopbackNeedsLocalhost: true,
    });
    return { host, ip: host, port, family: net.isIP(host) === 6 ? 6 : 4 };
  }

  const records: LookupAddress[] = await assertHostnameSafe(host, options);
  if (records.length === 0) {
    throw new Error(`DNS resolution returned no records for ${host}`);
  }
  const chosen = records.find((record) => record.family === options.preferFamily) ?? records[0]!;
  return {
    host,
    ip: chosen.address,
    port,
    family: chosen.family === 6 ? 6 : 4,
  };
}

/**
 * Callback `lookup` Node's `http` / `ws` / undici connect hooks accept,
 * plus the older `(hostname, callback)` call shape. One function body
 * serves both; `LookupFunction` alone cannot express the second.
 */
export interface PinnedLookup {
  (
    hostname: string,
    options: dns.LookupOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ): void;
  (
    hostname: string,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | dns.LookupAddress[],
      family?: number
    ) => void
  ): void;
}

/**
 * Node-compatible `lookup` function that always returns the pinned IP.
 * Suitable for `undici.Agent({ connect: { lookup } })` and Node `net`/`tls`
 * connect options.
 */
export function createPinnedLookup(host: string, ip: string): PinnedLookup {
  const family: 4 | 6 = net.isIP(ip) === 6 ? 6 : 4;
  const lookup = (hostname: string, optsOrCb: unknown, maybeCb?: unknown): void => {
    const callback = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb) as
      | ((
          err: NodeJS.ErrnoException | null,
          address: string | Array<{ address: string; family: number }>,
          family?: number
        ) => void)
      | undefined;
    const lookupOptions = (
      typeof optsOrCb === 'object' && optsOrCb !== null ? optsOrCb : {}
    ) as dns.LookupOptions;
    if (!callback) return;
    if (hostname !== host) {
      // A pinned connection must never resolve a hostname other than the one we
      // validated. Transports refuse redirects themselves; this is the backstop
      // if one is ever followed. Passing it through to the system resolver would
      // reach an unvalidated, possibly internal/metadata target. Fail closed.
      callback(
        new Error(`pinned lookup refused unexpected hostname "${hostname}" (pinned to "${host}")`),
        '',
        family
      );
      return;
    }
    if (lookupOptions.all) {
      callback(null, [{ address: ip, family }], family);
      return;
    }
    callback(null, ip, family);
  };
  return lookup as PinnedLookup;
}

/**
 * Pinned-fetch wrapper: same signature as native fetch, but the underlying
 * undici dispatcher uses a `lookup` hook that always returns `ip` for `host`.
 * SNI + Host header continue to use `host` (preserves TLS validation).
 */
export function createPinnedFetch(
  host: string,
  ip: string,
  connectOptions: Record<string, unknown> = {}
): typeof globalThis.fetch {
  return createClosablePinnedFetch(host, ip, connectOptions).fetch;
}

/** A pinned fetch plus `close()` to release its undici Agent (sockets/pool). */
export interface ClosablePinnedFetch {
  fetch: typeof globalThis.fetch;
  close: () => Promise<void>;
}

/**
 * Same as {@link createPinnedFetch} but hands back the Agent's `close()` so
 * short-lived callers (e.g. one token request per refresh) don't leak a
 * connection pool per call.
 */
export function createClosablePinnedFetch(
  host: string,
  ip: string,
  connectOptions: Record<string, unknown> = {}
): ClosablePinnedFetch {
  const agent = new Agent({
    connect: {
      ...connectOptions,
      lookup: createPinnedLookup(host, ip),
    } as Agent.Options['connect'],
  });
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const undiciInit: UndiciRequestInit = {
      ...(init as UndiciRequestInit | undefined),
      dispatcher: agent,
    } as UndiciRequestInit;
    return undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      undiciInit
    ) as unknown as Promise<Response>;
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, close: () => agent.close() };
}

/**
 * For MCP transports, which take the fetch as an opaque client. The pinned lookup
 * guards a redirect to another hostname, but an IP-literal target skips lookup, so
 * a redirect is refused here before it is followed. A caller can't opt out.
 */
export function rejectTransportRedirects(
  pinnedFetch: typeof globalThis.fetch
): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await pinnedFetch(input, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error(
        'MCP transport redirects are not permitted. Update the server URL to its final address.'
      );
    }
    return response;
  }) as typeof globalThis.fetch;
}
