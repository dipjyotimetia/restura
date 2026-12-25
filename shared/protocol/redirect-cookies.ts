/** Cookies across the hops of one request's redirect chain (RFC 6265 §5.4). */

import {
  type CookieHop,
  cookieMatchesUrl,
  cookiePairName,
  isCookieExpired,
  jarCookiesToAdd,
  mergeCookieHeader,
  type ResolvedCookie,
  resolveSetCookie,
} from './set-cookie';

/**
 * The Cookie header for the next hop of a redirect chain (browser semantics):
 * a cookie a hop of this chain set replaces the same-named pair in the
 * outgoing header (which carries the user's and the jar's cookies), and one a
 * hop deleted is dropped. Other pairs keep their place.
 */
export function applyChainCookies(
  outgoing: string | undefined,
  set: ReadonlyArray<{ name: string; value: string }>,
  deleted: ReadonlySet<string>
): string {
  // `set` is longest-path first: the first cookie of a name is the one sent.
  const byName = new Map<string, string>();
  for (const c of set) if (!byName.has(c.name)) byName.set(c.name, c.value);
  const pairs: string[] = [];
  const sent = new Set<string>();
  for (const pair of (outgoing ?? '').split(';')) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const name = cookiePairName(trimmed);
    const replacement = byName.get(name);
    if (replacement === undefined) {
      if (!deleted.has(name)) pairs.push(trimmed);
      continue;
    }
    if (sent.has(name)) continue;
    sent.add(name);
    pairs.push(`${name}=${replacement}`);
  }
  for (const c of set) {
    if (sent.has(c.name)) continue;
    sent.add(c.name);
    pairs.push(`${c.name}=${c.value}`);
  }
  return pairs.join('; ');
}

/** A cookie of the client's jar, as the redirect follower matches it against a hop. */
export type StoredCookie = Pick<
  ResolvedCookie,
  'name' | 'value' | 'domain' | 'hostOnly' | 'path' | 'secure' | 'expiresAt'
>;

/** Cookies matching `url`, longest path first (RFC 6265 §5.4 step 2). */
function cookiesFor<T extends StoredCookie>(cookies: readonly T[], url: string, now: number): T[] {
  const parsed = parseUrl(url);
  if (!parsed) return [];
  return cookies
    .filter((c) => cookieMatchesUrl(c, parsed, now))
    .sort((a, b) => b.path.length - a.path.length);
}

function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/**
 * Cookies set during one request's redirect chain (Postman/curl `-L -b` style):
 * a 3xx's Set-Cookie applies to the hops after it. Ephemeral — the renderer's
 * persistent jar is fed separately from the per-hop list.
 *
 * `stored` is the jar's part of the first Cookie header, matched again for every
 * hop (a cookie limited to one path or host must not follow the redirect, and
 * one of the target must join): the jar's cookies, and the names of those that
 * the first header already carries.
 */
export class RedirectCookieChain {
  private readonly stored: readonly StoredCookie[];
  private readonly storedNames: Set<string>;

  constructor(stored: readonly StoredCookie[] = [], sentNames: readonly string[] = []) {
    this.stored = stored;
    this.storedNames = new Set(sentNames);
  }

  /** The pairs of the first request's Cookie header that the user wrote. */
  ownPairs(header: string | undefined): string | undefined {
    if (this.storedNames.size === 0) return header;
    const own = (header ?? '')
      .split(';')
      .map((pair) => pair.trim())
      .filter((pair) => pair !== '' && !this.storedNames.has(cookiePairName(pair)));
    return own.length > 0 ? own.join('; ') : undefined;
  }

  /** The Cookie header for a hop to `url`; `own` is what the user wrote, if it still applies. */
  headerFor(url: string, own: string | undefined, now: number): string {
    const added = jarCookiesToAdd(own, cookiesFor(this.stored, url, now));
    for (const { name } of added) this.storedNames.add(name);
    return applyChainCookies(
      mergeCookieHeader(own, added),
      this.matching(url, now),
      this.deletedNames(url)
    );
  }

  private cookies: ResolvedCookie[] = [];
  private deleted: ResolvedCookie[] = [];
  readonly hops: CookieHop[] = [];
  /** URL of the last response recorded — the final URL once the chain ends. */
  lastUrl: string | undefined;
  /** Responses recorded: more than one means a redirect (or Digest retry) happened. */
  responses = 0;

  record(url: string, setCookies: string[], now: number): void {
    this.lastUrl = url;
    this.responses++;
    if (setCookies.length > 0) this.hops.push({ url, setCookies });
    for (const raw of setCookies) {
      const r = resolveSetCookie(raw, url, now);
      if (!r.ok) continue;
      const c = r.cookie;
      const same = (x: ResolvedCookie) =>
        x.name === c.name && x.domain === c.domain && x.path === c.path;
      this.cookies = this.cookies.filter((x) => !same(x));
      this.deleted = this.deleted.filter((x) => !same(x));
      if (isCookieExpired(c, now)) this.deleted.push(c);
      else this.cookies.push(c);
    }
  }

  /**
   * Names of cookies a hop of this chain deleted (expired Set-Cookie) that
   * would match `url` and that no live chain cookie re-sets.
   */
  deletedNames(url: string): Set<string> {
    const out = new Set<string>();
    if (this.deleted.length === 0) return out;
    const parsed = parseUrl(url);
    if (!parsed) return out;
    for (const c of this.deleted) {
      // Match on scope only: the deletion itself is what expired it.
      const { expiresAt: _expired, ...scope } = c;
      if (cookieMatchesUrl(scope, parsed, Number.NEGATIVE_INFINITY)) out.add(c.name);
    }
    return out;
  }

  /** Chain cookies for `url`, longest path first (RFC 6265 §5.4 step 2). */
  matching(url: string, now: number): ResolvedCookie[] {
    return cookiesFor(this.cookies, url, now);
  }
}
