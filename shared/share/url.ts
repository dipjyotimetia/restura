/**
 * Share-link URL format (ADR 0047, phase 3).
 *
 * Canonical (what Restura creates): `https://<host>/#/s/<id>?k=<key>`. The
 * renderer uses hash routing (ADR 0013), so `/s/:id` is a router path and
 * EVERYTHING after `#` — id and key — stays in the browser; it is never sent
 * in an HTTP request. Also accepted: `https://<host>/s/<id>#k=<key>`.
 *
 * `http:` is accepted only for loopback hosts (a local self-host server).
 */

export interface ShareLinkParts {
  /** `scheme://host[:port]` of the server holding the ciphertext. */
  origin: string;
  /** Opaque share id (>= 128-bit random, base64url). */
  id: string;
  /** Base64url AES-256 key: 32 bytes = 43 characters. */
  key: string;
}

export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
export const SHARE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True for `https:`, or `http:` on a loopback host. No credentials, no path. */
export function isAllowedShareOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.username || url.password) return false;
    if (url.origin !== origin) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  } catch {
    return false;
  }
}

function singleParam(params: URLSearchParams, name: string): string | null {
  if ([...params.keys()].some((k) => k !== name)) return null;
  const values = params.getAll(name);
  return values.length === 1 ? values[0]! : null;
}

function build(origin: string, id: string | undefined, key: string | null): ShareLinkParts | null {
  if (!id || !key || !SHARE_ID_PATTERN.test(id) || !SHARE_KEY_PATTERN.test(key)) return null;
  if (!isAllowedShareOrigin(origin)) return null;
  return { origin, id, key };
}

export function parseShareUrl(input: string): ShareLinkParts | null {
  if (typeof input !== 'string' || input.length > 4096) return null;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;

  // Hash-router form: `/#/s/<id>?k=<key>`
  if ((url.pathname === '/' || url.pathname === '') && !url.search && hash.startsWith('/s/')) {
    const queryAt = hash.indexOf('?');
    if (queryAt < 0) return null;
    const segments = hash.slice(0, queryAt).split('/');
    if (segments.length !== 3) return null;
    return build(
      url.origin,
      segments[2],
      singleParam(new URLSearchParams(hash.slice(queryAt + 1)), 'k')
    );
  }

  // Path form: `/s/<id>#k=<key>`
  const match = /^\/s\/([^/]+)$/.exec(url.pathname);
  if (match && !url.search && hash) {
    return build(url.origin, match[1], singleParam(new URLSearchParams(hash), 'k'));
  }
  return null;
}

export function formatShareUrl(parts: ShareLinkParts): string {
  return `${parts.origin}/#/s/${parts.id}?k=${parts.key}`;
}

/** The ciphertext endpoint. Carries the id only, never the key. */
export function shareApiUrl(parts: Pick<ShareLinkParts, 'origin' | 'id'>): string {
  return `${parts.origin}/api/share/${encodeURIComponent(parts.id)}`;
}
