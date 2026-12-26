/**
 * Share-link URL format (ADR 0047, phase 3).
 *
 * Canonical (what Restura creates): `https://<app>/#/s/<id>?[a=<api>&]k=<key>`.
 * `<app>` is the origin that serves the Restura web app; the renderer uses
 * hash routing (ADR 0013), so `/s/:id` is a router path and EVERYTHING after
 * `#` (id, key, api) stays in the browser; it is never sent in an HTTP request.
 *
 * `a=<api>` is present only when the deployment answers `/api/*` on a
 * different origin than the app (split deploy, e.g. app on restura.dev, API on
 * api.restura.dev). It must be a public `https:` origin.
 *
 * The path form `https://<host>/s/<id>#k=<key>` is NOT a clickable link (no
 * server routes `/s/…` to the app). It is accepted only where a link is pasted
 * or typed (`allowPathForm`: the import dialog's URL field and the CLI).
 *
 * `http:` is accepted for the app origin only on loopback hosts.
 */
import { validateURL } from '../protocol/url-validation';

export interface ShareLinkParts {
  /** `scheme://host[:port]` of the Restura app the link was created on. */
  origin: string;
  /** API origin holding the ciphertext, when it differs from `origin`. */
  api?: string;
  /** Opaque share id (>= 128-bit random, base64url). */
  id: string;
  /** Base64url AES-256 key: 32 bytes = 43 characters. */
  key: string;
}

/**
 * Where a share link came from. A `restura://share` deep link (any app or web
 * page can open one) downloads from public HTTPS origins only; a link the user
 * pasted, typed or opened in the address bar honours their Security settings
 * (desktop: Allow localhost / Allow private network addresses).
 */
export type ShareLinkSource = 'deep-link' | 'user';

/** A share link waiting in the import review, with where it came from. */
export interface ShareImportRequest {
  parts: ShareLinkParts;
  source: ShareLinkSource;
}

export interface ParseShareUrlOptions {
  /** Also accept `https://<host>/s/<id>#k=<key>` (pasted text, CLI). */
  allowPathForm?: boolean;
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

/** A split API origin: public `https:` origin only (no path, credentials, private or loopback host). */
export function isAllowedShareApiOrigin(api: string): boolean {
  try {
    const url = new URL(api);
    if (url.username || url.password || url.origin !== api || url.protocol !== 'https:') {
      return false;
    }
  } catch {
    return false;
  }
  return validateURL(api, {
    allowedSchemes: ['https:'],
    allowPrivateIPs: false,
    allowLocalhost: false,
  }).valid;
}

/** Exactly the allowed keys, each at most once. */
function strictParams(
  params: URLSearchParams,
  allowed: readonly string[]
): Map<string, string> | null {
  const out = new Map<string, string>();
  for (const [name, value] of params) {
    if (!allowed.includes(name) || out.has(name)) return null;
    out.set(name, value);
  }
  return out;
}

function build(
  origin: string,
  id: string | undefined,
  key: string | undefined,
  api: string | undefined
): ShareLinkParts | null {
  if (!id || !key || !SHARE_ID_PATTERN.test(id) || !SHARE_KEY_PATTERN.test(key)) return null;
  if (!isAllowedShareOrigin(origin)) return null;
  if (api !== undefined && !isAllowedShareApiOrigin(api)) return null;
  return { origin, ...(api !== undefined && api !== origin ? { api } : {}), id, key };
}

export function parseShareUrl(
  input: string,
  options: ParseShareUrlOptions = {}
): ShareLinkParts | null {
  if (typeof input !== 'string' || input.length > 4096) return null;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;

  // Hash-router form: `/#/s/<id>?[a=<api>&]k=<key>`
  if ((url.pathname === '/' || url.pathname === '') && !url.search && hash.startsWith('/s/')) {
    const queryAt = hash.indexOf('?');
    if (queryAt < 0) return null;
    const segments = hash.slice(0, queryAt).split('/');
    if (segments.length !== 3) return null;
    const params = strictParams(new URLSearchParams(hash.slice(queryAt + 1)), ['a', 'k']);
    if (!params) return null;
    return build(url.origin, segments[2], params.get('k'), params.get('a'));
  }

  // Path form (paste / CLI only): `/s/<id>#k=<key>`
  const match = /^\/s\/([^/]+)$/.exec(url.pathname);
  if (options.allowPathForm && match && !url.search && hash) {
    const params = strictParams(new URLSearchParams(hash), ['a', 'k']);
    if (!params) return null;
    return build(url.origin, match[1], params.get('k'), params.get('a'));
  }
  return null;
}

export function formatShareUrl(parts: ShareLinkParts): string {
  const params = new URLSearchParams();
  if (parts.api && parts.api !== parts.origin) params.set('a', parts.api);
  params.set('k', parts.key);
  return `${parts.origin}/#/s/${parts.id}?${params.toString()}`;
}

/** The ciphertext endpoint. Carries the id only, never the key. */
export function shareApiUrl(parts: Pick<ShareLinkParts, 'origin' | 'api' | 'id'>): string {
  return `${parts.api ?? parts.origin}/api/share/${encodeURIComponent(parts.id)}`;
}
