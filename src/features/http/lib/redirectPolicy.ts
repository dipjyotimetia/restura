import { getHeaderCI } from '@shared/protocol/binary';
import type { ProxyRequestBody } from '@shared/protocol/proxy-schema';
import { authHeaderNames } from '@shared/protocol/request-spec';
import { jarCookiesToAdd } from '@shared/protocol/set-cookie';
import { hasCapability } from '@/lib/shared/capabilityHere';
import type { AuthConfig, RequestSettings } from '@/types';
import { type CookieItem, storedCookiesForRedirects } from './cookieJar';

type RedirectPolicyBody = NonNullable<ProxyRequestBody['redirectPolicy']>;

/**
 * The per-request redirect policy threaded into the proxy body. Holds a field
 * only when its knob is set, so the default-behaviour path stays a no-op on the wire.
 */
export function buildRedirectPolicy(
  settings: RequestSettings,
  auth: AuthConfig | undefined
): RedirectPolicyBody {
  const redirectPolicy: RedirectPolicyBody = {};
  if (settings.followOriginalMethod !== undefined) {
    redirectPolicy.followOriginalMethod = settings.followOriginalMethod;
  }
  if (settings.followAuthHeader !== undefined) {
    redirectPolicy.followAuthHeader = settings.followAuthHeader;
  }
  if (settings.stripReferer !== undefined) {
    redirectPolicy.stripReferer = settings.stripReferer;
  }
  // followRedirects:false → maxRedirects:0 so the shared follower (and the
  // Electron manual handler) return the 3xx unfollowed. Use `=== false`, not
  // `!followRedirects`: a partial settings object (e.g. an imported collection
  // whose `settings` omits the field) leaves it `undefined`, which must fall
  // through to the default-follow path — not be treated as "off". Matches the
  // CLI executor's `=== false` check.
  if (settings.followRedirects === false) {
    redirectPolicy.maxRedirects = 0;
  } else if (settings.maxRedirects !== undefined) {
    redirectPolicy.maxRedirects = settings.maxRedirects;
  }

  const authHeaders = authHeaderNames(auth);
  if (authHeaders.length > 0) redirectPolicy.stripOnOriginChange = authHeaders;
  return redirectPolicy;
}

/**
 * The jar for the redirect follower: which cookies a later hop may need, and
 * which names of the first Cookie header come from the jar rather than from the
 * user's `headers`. Nothing for a request that follows no redirect.
 */
export function redirectCookies(
  policy: RedirectPolicyBody,
  headers: Record<string, string>,
  jar: readonly CookieItem[],
  matching: readonly CookieItem[],
  url: string
): Pick<RedirectPolicyBody, 'storedCookies' | 'storedCookieNames'> {
  if (jar.length === 0 || policy.maxRedirects === 0) return {};
  const otherSites = hasCapability('http.redirects.otherSiteCookies');
  const added = jarCookiesToAdd(
    getHeaderCI(headers, 'cookie'),
    matching.map(({ key: name }) => ({ name }))
  );
  return {
    storedCookies: storedCookiesForRedirects(jar, Date.now(), otherSites ? undefined : url),
    storedCookieNames: added.map(({ name }) => name),
  };
}
