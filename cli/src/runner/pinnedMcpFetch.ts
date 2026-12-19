import type { LookupAddress, LookupOptions } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Fetcher } from '@shared/protocol/types';
import {
  assertResolvedAddressAllowed,
  isCloudMetadataHost,
  isPrivateAddress,
  validateURL,
} from '@shared/protocol/url-validation';
import { Agent, fetch as undiciFetch } from 'undici';
import { createUndiciFetcher } from './undiciFetcher.js';

interface PinnedAddress {
  host: string;
  ip: string;
}

/** Resolve and validate the target once; the dispatcher below then dials only this IP. */
export async function resolvePinnedMcpAddress(
  rawUrl: string,
  allowLocalhost: boolean,
  /** `--allow-private-ips`: RFC 1918 / CGNAT / link-local only; loopback stays behind `allowLocalhost`. */
  allowPrivateIps = false
): Promise<PinnedAddress> {
  const checked = validateURL(rawUrl, { allowLocalhost, allowPrivateIPs: allowPrivateIps });
  if (!checked.valid) throw new Error(`MCP transport URL rejected: ${checked.error}`);

  // `URL.hostname` keeps the brackets of an IPv6 literal (`[::1]`); without
  // stripping them `isIP` says "not an IP" and the literal goes to DNS.
  const host = new URL(rawUrl).hostname.replace(/^\[|\]$/g, '');
  if (isCloudMetadataHost(host)) {
    throw new Error(`MCP transport URL rejected: cloud metadata endpoint ${host}`);
  }
  if (isIP(host) !== 0) {
    assertResolvedAddressAllowed(host, host, {
      allowLocalhost,
      allowPrivateLiteralHost: allowPrivateIps || (isPrivateAddress(host) && allowLocalhost),
      loopbackNeedsLocalhost: true,
    });
    return { host, ip: host };
  }

  const records = await lookup(host, { all: true, verbatim: true });
  if (records.length === 0)
    throw new Error(`MCP transport DNS lookup returned no records: ${host}`);
  // A mixed result is unsafe: the resolver can otherwise choose an internal
  // address after the preflight succeeds with the public one.
  for (const record of records) {
    assertResolvedAddressAllowed(host, record.address, {
      allowLocalhost,
      allowPrivateLiteralHost: allowPrivateIps,
      loopbackNeedsLocalhost: true,
    });
  }
  return { host, ip: records[0]!.address };
}

/**
 * Callback `lookup` undici's connect hook accepts, plus the older
 * `(hostname, callback)` call shape. One function body serves both.
 */
export interface PinnedLookup {
  (
    hostname: string,
    options: LookupOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ): void;
  (
    hostname: string,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number
    ) => void
  ): void;
}

export function createPinnedLookup(host: string, ip: string): PinnedLookup {
  const family = isIP(ip) === 6 ? 6 : 4;
  const lookup = (hostname: string, optionsOrCallback: unknown, maybeCallback?: unknown): void => {
    const callback = (
      typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
    ) as ((error: Error | null, address: unknown, family?: number) => void) | undefined;
    if (!callback) return;
    if (hostname !== host) {
      callback(new Error(`pinned MCP lookup refused unexpected hostname: ${hostname}`), '', family);
      return;
    }
    // Node's autoSelectFamily asks for every record (`all: true`).
    if ((optionsOrCallback as { all?: boolean } | undefined)?.all === true) {
      callback(null, [{ address: ip, family }]);
      return;
    }
    callback(null, ip, family);
  };
  return lookup as PinnedLookup;
}

export interface PinnedFetchSession {
  /** DNS-pinned fetch that refuses any 3xx (MCP / A2A transports). */
  fetch: typeof globalThis.fetch;
  /**
   * DNS-pinned fetch that never follows a redirect and returns the 3xx
   * response as-is, for a caller that applies its own refusal (the OAuth2
   * token request refuses it at `resolveOAuth2Token`, the CLI's one seam).
   */
  manualRedirectFetch: typeof globalThis.fetch;
  /** DNS-pinned equivalent for the shared HTTP protocol executor. */
  fetcher: Fetcher;
  /** Ends all requests owned by this short-lived agent/MCP session. */
  dispose(): Promise<void>;
}

export function configuredProxyEnvironment(): string | undefined {
  return ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy'].find((name) =>
    Boolean(process.env[name])
  );
}

/**
 * True when `NO_PROXY` / `no_proxy` excludes the destination, so the env proxy
 * is bypassed and the connection is direct (and must therefore be pinned).
 * Mirrors undici's matching: `*`, exact host, or domain suffix, with an
 * optional `:port`.
 */
export function isNoProxyDestination(rawUrl: string): boolean {
  const list = process.env.NO_PROXY ?? process.env.no_proxy;
  if (!list) return false;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  for (const raw of list.split(/[,\s]+/)) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    let entryHost = entry;
    let entryPort = '';
    const m = /^(.*):(\d+)$/.exec(entry);
    if (m && !entry.includes(']')) {
      entryHost = m[1] ?? '';
      entryPort = m[2] ?? '';
    }
    if (entryPort && entryPort !== port) continue;
    entryHost = entryHost.replace(/^\*?\./, '').replace(/^\[|\]$/g, '');
    if (host === entryHost || host.endsWith(`.${entryHost}`)) return true;
  }
  return false;
}

function createPinnedAgent(address: PinnedAddress): Agent {
  return new Agent({
    connect: { lookup: createPinnedLookup(address.host, address.ip) } as Agent.Options['connect'],
  });
}

/**
 * DNS-pinned MCP fetch. Redirects are rejected rather than followed, because
 * an SDK-initiated redirect would otherwise need a new validated+ pinned
 * dispatcher. Users must configure the final MCP endpoint directly.
 */
export function createPinnedMcpFetchSession(allowLocalhost: boolean): PinnedFetchSession {
  const proxyVariable = configuredProxyEnvironment();
  if (proxyVariable) {
    throw new Error(
      `agent network tools cannot run with ${proxyVariable}: DNS-pinned direct transport ` +
        'does not support HTTP proxying; unset the proxy for this run'
    );
  }
  const agents = new Set<Agent>();
  let disposed = false;

  const agentFor = async (rawUrl: string): Promise<Agent> => {
    if (disposed) throw new DOMException('pinned fetch session disposed', 'AbortError');
    const address = await resolvePinnedMcpAddress(rawUrl, allowLocalhost);
    if (disposed) throw new DOMException('pinned fetch session disposed', 'AbortError');
    const agent = createPinnedAgent(address);
    if (disposed) {
      agent.destroy();
      throw new DOMException('pinned fetch session disposed', 'AbortError');
    }
    agents.add(agent);
    return agent;
  };

  const manualRedirectFetch = (async (input, init) => {
    const rawUrl = typeof input === 'string' || input instanceof URL ? input.toString() : input.url;
    const response = await undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher: await agentFor(rawUrl),
      redirect: 'manual',
    });
    return response as unknown as Response;
  }) as typeof globalThis.fetch;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const response = await manualRedirectFetch(input, init);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error(
        'MCP transport redirects are not permitted. Update the server URL to its final address.'
      );
    }
    return response;
  };

  return {
    fetch,
    manualRedirectFetch,
    fetcher: async (request) => createUndiciFetcher(await agentFor(request.url))(request),
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const agent of agents) agent.destroy();
      agents.clear();
    },
  };
}
