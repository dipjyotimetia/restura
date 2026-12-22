/**
 * Automatic proxy selection: the computer's own proxy setting, or a PAC file.
 * Chromium already implements both for every operating system, so a session that
 * never sends a request of the user's answers "which proxy for this URL?".
 */
import * as net from 'node:net';
import { isLoopbackAddress, validateURL } from '@shared/protocol/url-validation';
import { type Session, session } from 'electron';
import type { ProxyEndpoint } from './proxy-tunnel';

export interface AutoProxySource {
  type: 'system' | 'pac';
  pacUrl?: string;
}

const PAC_TIMEOUT_MS = 15_000;
const PAC_MAX_BYTES = 1024 * 1024;
/** A PAC file changes rarely; browsers re-read theirs on a similar scale. */
const PAC_REFRESH_MS = 10 * 60_000;
/** A PAC script may do DNS lookups of its own. */
const LOOKUP_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 3_000;
const PROBE_TTL_MS = 60_000;

const TYPES: Record<string, ProxyEndpoint['type']> = {
  PROXY: 'http',
  HTTPS: 'https',
  SOCKS: 'socks4',
  SOCKS4: 'socks4',
  SOCKS5: 'socks5',
};

type Candidate = Pick<ProxyEndpoint, 'type' | 'host' | 'port'> | 'direct';

/** Parse a PAC answer such as `PROXY a:8080; SOCKS5 b:1080; DIRECT`. */
export function parsePacResult(result: string): Candidate[] {
  const candidates: Candidate[] = [];
  for (const entry of result.split(';')) {
    const [keyword = '', address = ''] = entry.trim().split(/\s+/);
    if (keyword.toUpperCase() === 'DIRECT') candidates.push('direct');
    const type = TYPES[keyword.toUpperCase()];
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(address);
    if (!type || !parts?.[1]) continue;
    const port = parts[2] ? Number(parts[2]) : { http: 80, https: 443 }[type as string];
    candidates.push({ type, host: parts[1], port: port ?? 1080 });
  }
  return candidates;
}

async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  message: string,
  signal?: AbortSignal
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort = (): void => {};
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
    onAbort = () => reject(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  });
}

/**
 * Download the PAC file here rather than hand Chromium its URL: Chromium goes
 * direct without a word when it cannot load one.
 */
async function loadPac(pacUrl: string): Promise<string> {
  const allowed = validateURL(pacUrl, {
    allowLocalhost: true,
    allowPrivateIPs: true,
    allowedSchemes: ['http:', 'https:'],
  });
  if (!allowed.valid) throw new Error(`Proxy PAC address rejected: ${allowed.error}`);
  const direct = session.fromPartition('restura-pac-download', { cache: false });
  await direct.setProxy({ mode: 'direct' });
  let script: string;
  try {
    const response = await direct.fetch(pacUrl, {
      signal: AbortSignal.timeout(PAC_TIMEOUT_MS),
      credentials: 'omit',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    script = await response.text();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Could not load the proxy PAC file from ${new URL(pacUrl).host}: ${reason}`, {
      cause,
    });
  }
  if (script.length > PAC_MAX_BYTES || !script.includes('FindProxyForURL')) {
    throw new Error('The proxy PAC address did not return a PAC file (no FindProxyForURL)');
  }
  return script;
}

let current: { key: string; loadedAt: number; ready: Promise<Session> } | undefined;

async function openSession(source: AutoProxySource): Promise<Session> {
  if (source.type === 'system') {
    const system = session.fromPartition('restura-proxy-system', { cache: false });
    await system.setProxy({ mode: 'system' });
    return system;
  }
  if (!source.pacUrl)
    throw new Error(
      'Settings → Proxy has no usable PAC file address: it has to start with http:// or https://'
    );
  const script = await loadPac(source.pacUrl);
  // One per address: a slow load of the previous one must not replace these rules.
  const pac = session.fromPartition(`restura-proxy-pac ${source.pacUrl}`, { cache: false });
  const encoded = Buffer.from(script).toString('base64');
  await pac.setProxy({
    mode: 'pac_script',
    pacScript: `data:application/x-ns-proxy-autoconfig;base64,${encoded}`,
  });
  return pac;
}

function proxySession(source: AutoProxySource): Promise<Session> {
  const key = `${source.type} ${source.pacUrl ?? ''}`;
  const previous = current?.key === key ? current : undefined;
  if (previous && (source.type === 'system' || Date.now() - previous.loadedAt < PAC_REFRESH_MS)) {
    return previous.ready;
  }
  const entry = { key, loadedAt: Date.now(), ready: openSession(source) };
  // A PAC server that is briefly down does not take the known rules away.
  if (previous) entry.ready = entry.ready.catch(() => previous.ready);
  entry.ready.catch(() => {
    if (current === entry) current = undefined;
  });
  current = entry;
  return entry.ready;
}

const probes = new Map<string, { at: number; answers: Promise<boolean> }>();

function answers(host: string, port: number): Promise<boolean> {
  const key = `${host}:${port}`;
  const known = probes.get(key);
  if (known && Date.now() - known.at < PROBE_TTL_MS) return known.answers;
  const probe = new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: host.replace(/^\[(.*)\]$/, '$1'), port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
  probes.set(key, { at: Date.now(), answers: probe });
  return probe;
}

/** The first candidate that answers, as a browser fails over; else the first. */
async function firstAvailable(candidates: Candidate[]): Promise<Candidate | undefined> {
  for (const [index, candidate] of candidates.entries()) {
    const last = index === candidates.length - 1;
    if (candidate === 'direct' || (last && index === 0)) return candidate;
    if (await answers(candidate.host, candidate.port)) return candidate;
  }
  return candidates[0];
}

/**
 * The proxy the source names for `url`, or undefined for a direct connection.
 * Never for this machine. Only plain `http:` uses the rules for HTTP; every
 * other protocol needs a tunnel, so it asks as `https:` does.
 */
export async function findAutoProxy(
  source: AutoProxySource,
  url: URL,
  signal?: AbortSignal
): Promise<Pick<ProxyEndpoint, 'type' | 'host' | 'port'> | undefined> {
  if (isLoopbackAddress(url.hostname)) return undefined;
  signal?.throwIfAborted();
  const scheme = url.protocol === 'http:' ? 'http:' : 'https:';
  const chosen = await withTimeout(
    proxySession(source)
      .then((s) => s.resolveProxy(`${scheme}//${url.host}/`))
      .then((result) => firstAvailable(parsePacResult(result))),
    LOOKUP_TIMEOUT_MS,
    'Looking up the proxy took too long',
    signal
  );
  if (!chosen) throw new Error(`The proxy rules gave no usable answer for ${url.host}`);
  return chosen === 'direct' ? undefined : chosen;
}
