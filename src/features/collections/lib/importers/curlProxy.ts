/** cURL's credential (`-u`, `-U`) and proxy (`-x`) syntax. */

import type { ProxyAuthScheme } from '@shared/types/security';
import type { ProxyConfig } from '@/types';

export interface Credentials {
  username: string;
  password: string;
}

export function splitCredentials(value: string): Credentials {
  const separator = value.indexOf(':');
  return separator === -1
    ? { username: value, password: '' }
    : { username: value.slice(0, separator), password: value.slice(separator + 1) };
}

/** curl's proxy schemes; the `h` / `a` forms only move the DNS lookup to the proxy. */
const PROXY_TYPES: Readonly<Record<string, ProxyConfig['type']>> = {
  http: 'http',
  https: 'https',
  socks4: 'socks4',
  socks4a: 'socks4',
  socks5: 'socks5',
  socks5h: 'socks5',
};

function decodeUserInfo(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * `[scheme://][user:password@]host[:port]`, split by hand: the URL class drops an
 * explicit default port, and curl's own default is 1080, not the scheme's.
 */
export function parseProxy(value: string): ProxyConfig {
  const schemeEnd = value.indexOf('://');
  const scheme = schemeEnd === -1 ? 'http' : value.slice(0, schemeEnd).toLowerCase();
  const type = Object.hasOwn(PROXY_TYPES, scheme) ? PROXY_TYPES[scheme] : undefined;
  if (!type) throw new Error(`Unsupported cURL proxy protocol: ${scheme}:`);
  const authority =
    (schemeEnd === -1 ? value : value.slice(schemeEnd + 3)).split(/[/?#]/, 1)[0] ?? '';
  const at = authority.lastIndexOf('@');
  const target = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(authority.slice(at + 1));
  if (!target?.[1]) throw new Error('cURL command contains an invalid proxy address.');
  const proxy: ProxyConfig = {
    enabled: true,
    type,
    host: target[1],
    port: Number(target[2] ?? (type === 'https' ? 443 : 1080)),
  };
  if (at === -1) return proxy;
  const { username, password } = splitCredentials(authority.slice(0, at));
  return {
    ...proxy,
    auth: { username: decodeUserInfo(username), password: decodeUserInfo(password) },
  };
}

/** `--proxy-user` wins over credentials in the proxy URL, as in curl. */
export function withProxyCredentials(
  proxy: ProxyConfig,
  user: Credentials | undefined,
  scheme: ProxyAuthScheme | undefined
): ProxyConfig {
  const credentials = user ?? proxy.auth;
  // Negotiate uses the signed-in account, so it needs no user name.
  if (!credentials && scheme !== 'negotiate') return proxy;
  return {
    ...proxy,
    auth: {
      username: credentials?.username ?? '',
      password: credentials?.password ?? '',
      ...(scheme ? { scheme } : {}),
    },
  };
}
