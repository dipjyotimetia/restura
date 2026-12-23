import type { ProxyRequestBody } from '@shared/protocol/proxy-schema';
import { authHeaderNames } from '@shared/protocol/request-spec';
import type { AuthConfig, RequestSettings } from '@/types';

/**
 * The per-request redirect policy threaded into the proxy body. Holds a field
 * only when its knob is set, so the default-behaviour path stays a no-op on the wire.
 */
export function buildRedirectPolicy(
  settings: RequestSettings,
  auth: AuthConfig | undefined
): NonNullable<ProxyRequestBody['redirectPolicy']> {
  const redirectPolicy: NonNullable<ProxyRequestBody['redirectPolicy']> = {};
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
