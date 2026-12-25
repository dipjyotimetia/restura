/**
 * The renderer cookie jar's RFC 6265 rules, kept pure so they unit-test without
 * the store: which Set-Cookie fields a response may store (and against which
 * URL), which stored cookies a request carries, and how they join a Cookie
 * header the user may have written themselves.
 *
 * Parsing and the per-cookie rules (Max-Age over Expires, Domain must
 * domain-match the request host, host-only cookies, default path) live in
 * `@shared/protocol/set-cookie` so the proxy's per-request redirect chain uses
 * the same ones. The jar adds the public-suffix check, which needs a suffix list.
 */
import { MAX_STORED_COOKIES, StoredCookiesSchema } from '@shared/protocol/proxy-schema';
import type { StoredCookie } from '@shared/protocol/redirect-cookies';
import {
  type CookieHop,
  type CookieMismatch,
  cookieHost,
  cookieMismatch,
  mergeCookieHeader,
  resolveSetCookie,
} from '@shared/protocol/set-cookie';
import { getPublicSuffix } from 'tough-cookie';

/** A stored cookie (persisted shape; see useCookieStore). */
export interface CookieItem {
  id: string;
  key: string;
  value: string;
  domain: string;
  path: string;
  expires?: string;
  secure: boolean;
  httpOnly: boolean;
  /**
   * Set from a response without a Domain attribute: sent to `domain` only, never
   * to its subdomains (RFC 6265 §5.3 step 6). Absent on cookies stored before
   * the flag existed and on hand-made cookies, which keep matching subdomains.
   */
  hostOnly?: boolean;
  lastAccessed?: string;
}

// PSL lookup tuned for an API client used heavily against local runtimes:
// allowSpecialUseDomain keeps `localhost` a valid registrable name, and
// ignoreError makes special-use/IP hosts return undefined instead of throwing.
const PUBLIC_SUFFIX_OPTIONS = { allowSpecialUseDomain: true, ignoreError: true } as const;

/** True for `com`, `co.uk` — and for hosts no suffix list knows: IPs, single labels. */
export function isPublicSuffix(domain: string): boolean {
  return !getPublicSuffix(domain, PUBLIC_SUFFIX_OPTIONS);
}

/** The site a host belongs to (`api.example.com` → `example.com`); the host itself without one. */
export function cookieSite(host: string): string {
  return getPublicSuffix(host, PUBLIC_SUFFIX_OPTIONS) ?? host;
}

/** A cookie domain as the jar compares it: lowercase, no leading dot or IPv6 brackets. */
export function normalizeCookieDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^\./, '')
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

/** When a cookie expires (epoch ms); undefined for a session cookie. */
export function expiryMs(cookie: Pick<CookieItem, 'expires'>): number | undefined {
  if (!cookie.expires) return undefined;
  const at = new Date(cookie.expires).getTime();
  return Number.isNaN(at) ? undefined : at;
}

/** What names one stored cookie (RFC 6265 §5.3 step 11): host-only or not is no part of it. */
export type CookieIdentity = Pick<CookieItem, 'key' | 'domain' | 'path'>;

export function sameIdentity(a: CookieIdentity, b: CookieIdentity): boolean {
  return (
    a.key === b.key &&
    a.path === b.path &&
    normalizeCookieDomain(a.domain) === normalizeCookieDomain(b.domain)
  );
}

/** The jar with `cookie` in it, in place of the one with its id (an edit) and of any twin. */
export function putCookie(jar: readonly CookieItem[], cookie: CookieItem): CookieItem[] {
  const next = { ...cookie, domain: normalizeCookieDomain(cookie.domain) };
  const at = jar.findIndex((c) => c.id === cookie.id || sameIdentity(c, next));
  if (at < 0) return [...jar, next];
  const later = jar.slice(at + 1).filter((c) => c.id !== cookie.id && !sameIdentity(c, next));
  return [...jar.slice(0, at), next, ...later];
}

/**
 * Store every hop's Set-Cookie fields against the URL that sent them, in order,
 * and return the updated jar. A field is skipped when RFC 6265 §5.3 says to
 * ignore it (Domain that does not domain-match the host, or a public suffix);
 * `Max-Age<=0` or a past `Expires` deletes the stored cookie it names.
 */
export function applySetCookies(
  jar: readonly CookieItem[],
  hops: readonly CookieHop[],
  now: number,
  makeId: () => string
): CookieItem[] {
  let next = [...jar];
  for (const hop of hops) {
    for (const raw of hop.setCookies) {
      const resolved = resolveSetCookie(raw, hop.url, now);
      if (!resolved.ok) continue;
      const c = resolved.cookie;
      // RFC 6265 §5.3 step 5: `Domain=` a public suffix (or an IP address, or a
      // one-word host) is ignored, unless it names the very host that answered.
      const suffixOnly = !c.hostOnly && isPublicSuffix(c.domain);
      if (suffixOnly && cookieHost(new URL(hop.url)) !== c.domain) continue;

      const identity = { key: c.name, domain: c.domain, path: c.path };
      const existing = next.find((x) => sameIdentity(x, identity));
      next = next.filter((x) => !sameIdentity(x, identity));
      if (c.expiresAt !== undefined && c.expiresAt <= now) continue;

      next.push({
        id: existing?.id ?? makeId(),
        key: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        ...(c.expiresAt !== undefined ? { expires: new Date(c.expiresAt).toISOString() } : {}),
        secure: c.secure,
        httpOnly: c.httpOnly,
        hostOnly: c.hostOnly || suffixOnly,
        lastAccessed: new Date(now).toISOString(),
      });
    }
  }
  return next;
}

/**
 * The hops a response's cookies belong to: the proxy's per-hop list when it
 * followed redirects, else the response's own cookies against `finalUrl` (or
 * the requested URL when the proxy reported none).
 */
export function responseCookieHops(
  response: { setCookies?: string[]; cookieHops?: CookieHop[]; finalUrl?: string },
  requestedUrl: string
): CookieHop[] {
  if (response.cookieHops && response.cookieHops.length > 0) return response.cookieHops;
  const setCookies = response.setCookies ?? [];
  if (setCookies.length === 0) return [];
  return [{ url: response.finalUrl ?? requestedUrl, setCookies }];
}

/** Why the jar keeps a stored cookie off a request to `url`; undefined when it is sent. */
export function jarMismatch(cookie: CookieItem, url: URL, now: number): CookieMismatch | undefined {
  const domain = normalizeCookieDomain(cookie.domain);
  // Public-suffix guard (RFC 6265 §5.3): a cookie scoped to a bare public
  // suffix (`com`, `co.uk`) never leaks to every site under it; it is only
  // ever sent back to that exact host.
  if (isPublicSuffix(domain) && cookieHost(url) !== domain) return 'domain';
  const at = expiryMs(cookie);
  return cookieMismatch(
    {
      domain,
      hostOnly: cookie.hostOnly === true,
      path: cookie.path || '/',
      secure: cookie.secure,
      ...(at !== undefined ? { expiresAt: at } : {}),
    },
    url,
    now
  );
}

/** Stored cookies a request to `url` carries, longest path first (RFC 6265 §5.4). */
export function cookiesForUrl(jar: readonly CookieItem[], url: string, now: number): CookieItem[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  return jar
    .filter((cookie) => jarMismatch(cookie, parsed, now) === undefined)
    .sort((a, b) => (b.path || '/').length - (a.path || '/').length);
}

/**
 * The jar as the redirect follower takes it, to match it again for every hop.
 * `onlySiteOf` keeps the cookies of other sites back. A cookie over the wire
 * limits is left out rather than failing the request.
 */
export function storedCookiesForRedirects(
  jar: readonly CookieItem[],
  now: number,
  onlySiteOf?: string
): StoredCookie[] {
  const site = onlySiteOf === undefined ? undefined : cookieSite(cookieHost(new URL(onlySiteOf)));
  const stored: StoredCookie[] = [];
  for (const cookie of jar) {
    const expiresAt = expiryMs(cookie);
    if (expiresAt !== undefined && expiresAt <= now) continue;
    const domain = normalizeCookieDomain(cookie.domain);
    if (site !== undefined && cookieSite(domain) !== site) continue;
    const entry = {
      name: cookie.key,
      value: cookie.value,
      domain,
      hostOnly: cookie.hostOnly === true || isPublicSuffix(domain),
      path: cookie.path || '/',
      secure: cookie.secure,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
    if (StoredCookiesSchema.safeParse([entry]).success) stored.push(entry);
  }
  return stored.slice(-MAX_STORED_COOKIES);
}

/**
 * `headers` with the jar's cookies joined into its Cookie header. The header is
 * found in any casing; cookies the user wrote there win on a name conflict and
 * the jar adds only the names they do not carry.
 */
export function withJarCookies(
  headers: Record<string, string>,
  jarCookies: ReadonlyArray<Pick<CookieItem, 'key' | 'value'>>
): Record<string, string> {
  if (jarCookies.length === 0) return headers;
  const name = Object.keys(headers).find((k) => k.toLowerCase() === 'cookie') ?? 'Cookie';
  const merged = mergeCookieHeader(
    headers[name],
    jarCookies.map((c) => ({ name: c.key, value: c.value }))
  );
  return { ...headers, [name]: merged };
}
