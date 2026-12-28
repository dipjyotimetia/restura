/**
 * `pm.cookies` over a cookie jar. No store import, so the script worker can use
 * the same code over its copy of the jar.
 */
import { cookieHost, defaultCookiePath } from '@shared/protocol/set-cookie';
import type { PmCookieAdapter, PmCookieRecord } from '@shared/scripts/cookie-adapter';
import { v4 as uuidv4 } from 'uuid';
import { type CookieItem, sameIdentity } from '@/features/http/lib/cookieJar';

/** The part of `useCookieStore` that scripts need. */
export interface ScriptCookieJar {
  getCookiesForUrl(url: string): CookieItem[];
  addCookie(cookie: CookieItem): void;
  deleteCookie(id: string): void;
}

function toPmRecord(c: CookieItem): PmCookieRecord {
  return {
    name: c.key,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(c.expires ? { expires: c.expires } : {}),
  };
}

function inferDomainPath(url: string): { domain: string; path: string; secure: boolean } {
  try {
    const u = new URL(url);
    return { domain: cookieHost(u), path: defaultCookiePath(u), secure: u.protocol === 'https:' };
  } catch {
    return { domain: '', path: '/', secure: false };
  }
}

/**
 * Up to 1.30 a script's cookie without a path went to the URL's full path, with
 * the id `domain|path|name`. Such a cookie is sent first, so it would hide the
 * one stored now.
 */
function dropFullPathCookie(jar: ScriptCookieJar, url: string, name: string, domain: string) {
  for (const c of jar.getCookiesForUrl(url)) {
    const path = new URL(url).pathname;
    if (sameIdentity(c, { key: name, domain, path }) && c.id.endsWith(`|${path}|${name}`)) {
      jar.deleteCookie(c.id);
    }
  }
}

/**
 * Build a cookie adapter scoped to the supplied request URL. The
 * `forCurrentUrl()` method is what `pm.cookies.get(name)` / `pm.cookies.has(name)`
 * read; jar operations take an explicit URL.
 */
export function cookieAdapterFor(
  jar: ScriptCookieJar,
  currentUrl: string | undefined
): PmCookieAdapter {
  return {
    forCurrentUrl() {
      if (!currentUrl) return [];
      return jar.getCookiesForUrl(currentUrl).map(toPmRecord);
    },
    getForUrl(url) {
      return jar.getCookiesForUrl(url).map(toPmRecord);
    },
    add(url, cookie) {
      const inferred = inferDomainPath(url);
      const domain = cookie.domain ?? inferred.domain;
      if (cookie.path === undefined) dropFullPathCookie(jar, url, cookie.name, domain);
      jar.addCookie({
        id: uuidv4(),
        key: cookie.name,
        value: cookie.value,
        domain,
        path: cookie.path ?? inferred.path,
        secure: cookie.secure ?? inferred.secure,
        httpOnly: cookie.httpOnly ?? false,
        ...(cookie.expires ? { expires: cookie.expires } : {}),
      });
    },
    unset(url, name) {
      for (const c of jar.getCookiesForUrl(url)) if (c.key === name) jar.deleteCookie(c.id);
    },
    clear(url) {
      for (const c of jar.getCookiesForUrl(url)) jar.deleteCookie(c.id);
    },
  };
}
