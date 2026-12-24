import { isIpv4Cidr } from '@shared/protocol/proxy-bypass';

const HOST_NAME = /^(?!-)[a-z0-9_-]{1,63}(?:\.[a-z0-9_-]{1,63})*\.?$/i;
const IPV6 = /^\[?[0-9a-f]*:[0-9a-f:.]*\]?$/i;

function isHost(text: string): boolean {
  return HOST_NAME.test(text) || IPV6.test(text);
}

/**
 * The proxy host as typed or pasted, often as an address: `http://proxy:3128/`
 * becomes host `proxy` and port `3128`. Null when no host can be read from it.
 */
export function parseProxyHost(text: string): { host: string; port?: number } | null {
  const bare = text
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/?#].*$/, '');
  if (bare === '') return { host: '' };
  const withPort = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(bare);
  const host = withPort?.[1] ?? bare;
  const port = withPort ? Number(withPort[2]) : undefined;
  if (!isHost(host) || (port !== undefined && (port < 1 || port > 65535))) return null;
  return { host, ...(port !== undefined ? { port } : {}) };
}

/** One bypass entry in the form the matcher reads, or null when it could never match. */
export function parseBypassEntry(text: string): string | null {
  const entry = text.trim();
  if (entry === '*' || isIpv4Cidr(entry)) return entry;
  if (entry.includes('*')) return isHost(entry.replaceAll('*', 'x')) ? entry : null;
  // A slash after a bare address is a range that is not one, such as 10.0.0.0/99.
  if (/^[\d.]+\//.test(entry)) return null;
  // A pasted address stands for its host: the port and path are not compared.
  return parseProxyHost(entry)?.host || null;
}
