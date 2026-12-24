/** Which stored cookies a request sends, and why the others of its site stay behind. */

import { collectEnabledHeaders, mergeAuthHeaders } from '@shared/protocol/request-spec';
import {
  type CookieMismatch,
  cookieHeaderNames,
  cookieHost,
  jarCookiesToAdd,
} from '@shared/protocol/set-cookie';
import { buildAuthCredential } from '@/features/auth/lib/buildAuthCredential';
import { resolveAuthVariables } from '@/features/auth/lib/resolveAuthVariables';
import {
  type CookieItem,
  cookieSite,
  cookiesForUrl,
  jarMismatch,
  normalizeCookieDomain,
} from '@/features/http/lib/cookieJar';
import { withResolvedNames } from '@/features/http/lib/requestExecutorHelpers';
import { resolveSendUrl } from '@/features/http/lib/sendUrl';
import { type RequestScope, resolveRequestScopeText } from '@/lib/shared/resolveRequestScope';
import type { HttpRequest } from '@/types';

export type NotSentReason = CookieMismatch | 'jar-off' | 'own-header' | 'shadowed';

export type RequestCookiePlan =
  | {
      ok: true;
      host: string;
      jarOff: boolean;
      sent: CookieItem[];
      notSent: Array<{ cookie: CookieItem; reason: NotSentReason }>;
    }
  | { ok: false; problem: string };

/** The Cookie header the request writes itself: its header rows, or an API key named Cookie. */
function ownCookieHeader(
  request: HttpRequest,
  resolve: (text: string, field: string) => string
): string | undefined {
  const rows = withResolvedNames(
    request.headers,
    () => false,
    (key) => resolve(key, 'header name')
  );
  const isCookie = (name: string) => name.toLowerCase() === 'cookie';
  const headers = collectEnabledHeaders(
    rows.views.filter((row) => isCookie(row.key)),
    (row) => resolve(row.value, 'header "Cookie"')
  );
  if (request.auth.type === 'api-key') {
    const auth = resolveAuthVariables(request.auth, (text) => resolve(text, 'auth'));
    mergeAuthHeaders(headers, buildAuthCredential(auth).headers);
  }
  return Object.entries(headers).find(([name]) => isCookie(name))?.[1];
}

/**
 * Match the jar against a request as the executor will: the same URL, the same
 * cookie rules and the same merge with the request's own Cookie header. What a
 * pre-request script changes can't be known here.
 */
export function planRequestCookies(
  request: HttpRequest,
  scope: RequestScope,
  jar: readonly CookieItem[],
  jarOff: boolean,
  now: number
): RequestCookiePlan {
  if (!request.url.trim()) return { ok: false, problem: 'Enter a URL for this request first.' };
  const resolve = (text: string, field: string) => resolveRequestScopeText(text, scope, field);
  let href: string;
  let url: URL;
  let header: string | undefined;
  try {
    href = resolveSendUrl(request, resolve, scope.secretVariables);
    url = new URL(href);
    header = ownCookieHeader(request, resolve);
  } catch (error) {
    // `new URL` puts the whole address in its message, which can hold a secret value.
    const invalid = error instanceof TypeError || !(error instanceof Error);
    return { ok: false, problem: invalid ? 'This request’s URL isn’t valid.' : error.message };
  }

  const matching = cookiesForUrl(jar, href, now);
  const added = new Set(
    jarCookiesToAdd(
      header,
      matching.map((cookie) => ({ name: cookie.key, id: cookie.id }))
    ).map(({ id }) => id)
  );
  const ownNames = cookieHeaderNames(header);
  const host = cookieHost(url);
  const reasonFor = (cookie: CookieItem): NotSentReason | undefined => {
    const mismatch = jarMismatch(cookie, url, now);
    if (mismatch || jarOff) return mismatch ?? 'jar-off';
    if (added.has(cookie.id)) return undefined;
    return ownNames.has(cookie.key) ? 'own-header' : 'shadowed';
  };

  const notSent: Array<{ cookie: CookieItem; reason: NotSentReason }> = [];
  for (const cookie of jar) {
    const reason = reasonFor(cookie);
    const sameSite = cookieSite(normalizeCookieDomain(cookie.domain)) === cookieSite(host);
    if (reason && sameSite) notSent.push({ cookie, reason });
  }
  return {
    ok: true,
    host,
    jarOff,
    sent: jarOff ? [] : matching.filter((cookie) => added.has(cookie.id)),
    notSent,
  };
}

/** Each completes "Not sent: …". */
const REASON_TEXT: Record<NotSentReason, (cookie: CookieItem) => string> = {
  expired: () => 'it has expired',
  domain: (c) => `it belongs to ${normalizeCookieDomain(c.domain)}`,
  'host-only': (c) => `it is for ${normalizeCookieDomain(c.domain)} only, not its subdomains`,
  path: (c) => `it is only for paths under ${c.path}`,
  secure: () => 'it is Secure and this URL isn’t https',
  'jar-off': () => 'the cookie jar is off for this request',
  'own-header': (c) => `the request’s own Cookie header sets ${c.key}`,
  shadowed: (c) => `another ${c.key} cookie with a more specific path goes instead`,
};

export function notSentText(cookie: CookieItem, reason: NotSentReason): string {
  return REASON_TEXT[reason](cookie);
}
