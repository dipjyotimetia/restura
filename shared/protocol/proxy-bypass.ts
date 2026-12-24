/**
 * The user-facing proxy bypass syntax, shared by the desktop app and the CLI:
 * exact host, `*.suffix` / `*suffix`, a `*` glob, or an IPv4 range such as
 * `10.0.0.0/8` (matches IP-literal hosts; names are not resolved) — literals never act as a
 * regex. Matching is case-insensitive, and IPv6 brackets are stripped from both
 * the host (`URL.hostname` keeps them) and each entry, so `::1` and `[::1]`
 * both match `http://[::1]/`.
 */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');
}

function ipv4ToNumber(value: string): number | undefined {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return undefined;
  const octets = value.split('.').map(Number);
  if (octets.some((octet) => octet > 255)) return undefined;
  return octets.reduce((total, octet) => total * 256 + octet, 0);
}

/** Whether `range` is an IPv4 range (`a.b.c.d/n`) the bypass list can match. */
export function isIpv4Cidr(range: string): boolean {
  const [base = '', prefix = '', ...rest] = range.split('/');
  const valid = ipv4ToNumber(base) !== undefined && /^\d{1,2}$/.test(prefix);
  return valid && Number(prefix) <= 32 && rest.length === 0;
}

/** Whether the IPv4 literal `host` is inside `range` (`a.b.c.d/n`). */
export function matchesIpv4Cidr(host: string, range: string): boolean {
  const [base = '', prefix = ''] = range.split('/');
  const address = ipv4ToNumber(host);
  const network = ipv4ToNumber(base);
  if (address === undefined || network === undefined || !/^\d{1,2}$/.test(prefix)) return false;
  const bits = Number(prefix);
  if (bits > 32) return false;
  const size = 2 ** (32 - bits);
  return Math.floor(address / size) === Math.floor(network / size);
}

export function isProxyBypassed(hostname: string, bypassList: readonly string[]): boolean {
  const host = normalize(hostname);
  return bypassList.some((raw) => {
    const pattern = normalize(raw);
    if (!pattern) return false;
    if (pattern.startsWith('*')) {
      const suffix = pattern.slice(1);
      return host.endsWith(suffix) || host === suffix.slice(1);
    }
    if (pattern.includes('*')) {
      return new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`).test(host);
    }
    return host === pattern || matchesIpv4Cidr(host, pattern);
  });
}
