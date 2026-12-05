/**
 * URL redaction for text that is sent to an AI provider.
 *
 * Pure string processing (no `URL` parsing for the tolerant path) so that
 * templated URLs such as `{{baseUrl}}/users?id=1` keep their structure and
 * remain useful to the model. Removed or masked:
 *
 * - userinfo (`user:pass@`)
 * - the fragment (`#access_token=...`)
 * - EVERY query value (keys are kept: `?api_key=[REDACTED]`)
 * - path segments that look like secrets or opaque identifiers (heuristic below)
 *
 * Path-segment heuristic (deliberately conservative; a false positive hides a
 * harmless segment, a false negative leaks one):
 *   - JWT-shaped: three dot-separated base64url parts, first starting `eyJ`
 *   - 32+ hex characters (hashes, API keys, signatures)
 *   - a known provider token pattern (sk-..., AKIA..., ghp_..., etc.)
 *   - 24+ chars of [A-Za-z0-9_+=-] containing letters AND digits with Shannon
 *     entropy >= 3.5 bits/char (random-looking tokens)
 * UUIDs are NOT masked by default (they are routine resource ids and the model
 * needs them to reason); pass `{ maskUuids: true }` to mask them as well.
 * Ordinary words, numeric ids, versions and `{{templates}}` are kept.
 *
 * This is NOT host or path anonymisation: hostnames and non-secret-looking path
 * segments still reach the provider (see ADR 0010 amendment).
 */

import { bodyTokenPatterns } from '../secret-patterns';

export const URL_REDACTED = '[REDACTED]';
export const INVALID_URL_PLACEHOLDER = '[REDACTED INVALID URL]';

export interface UrlRedactionOptions {
  /** Also mask UUID path segments. Default false. */
  maskUuids?: boolean;
}

const JWT_SEGMENT = /^eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$/;
const HEX_SEGMENT = /^[0-9a-f]{32,}$/i;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKENISH_SEGMENT = /^[A-Za-z0-9_+=-]{24,}$/;

function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function isSecretLikePathSegment(
  segment: string,
  options: UrlRedactionOptions = {}
): boolean {
  const seg = safeDecode(segment);
  if (!seg || seg.includes('{{')) return false;
  if (UUID_SEGMENT.test(seg)) return options.maskUuids === true;
  if (JWT_SEGMENT.test(seg) || HEX_SEGMENT.test(seg)) return true;
  // Fresh instances: the shared patterns are stateful /g regexes.
  if (bodyTokenPatterns().some((re) => re.test(seg))) return true;
  return (
    TOKENISH_SEGMENT.test(seg) &&
    /[A-Za-z]/.test(seg) &&
    /\d/.test(seg) &&
    shannonEntropy(seg) >= 3.5
  );
}

function redactQuery(query: string): string {
  return query
    .split('&')
    .map((pair) => {
      if (pair === '') return pair;
      const eq = pair.indexOf('=');
      // A bare token with no `=` (`?abc123`) is itself a value.
      return eq === -1 ? URL_REDACTED : `${pair.slice(0, eq)}=${URL_REDACTED}`;
    })
    .join('&');
}

function redactPath(path: string, options: UrlRedactionOptions): string {
  return path
    .split('/')
    .map((seg) => {
      // Path parameters (`;jsessionid=...`) ride on the segment: judge the head
      // and treat any `;param` tail as a value.
      const semi = seg.indexOf(';');
      if (semi !== -1) {
        const head = seg.slice(0, semi);
        return `${isSecretLikePathSegment(head, options) ? URL_REDACTED : head};${URL_REDACTED}`;
      }
      return isSecretLikePathSegment(seg, options) ? URL_REDACTED : seg;
    })
    .join('/');
}

/**
 * Remove userinfo before the URL is split on `#`/`?`, so a password holding an
 * unencoded `#` or `?` cannot cut the authority short. The authority runs from
 * after an optional `scheme://` (or `{{var}}://`, `{{var}}//`) to the first
 * `/`; everything up to its last `@` is userinfo. Scheme-less `user:pw@host`
 * is covered too.
 */
function stripUserinfo(url: string): string {
  const lead = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\{\{[^}]*\}\}:?)?\/\//.exec(url)?.[0] ?? '';
  const slash = url.indexOf('/', lead.length);
  const end = slash === -1 ? url.length : slash;
  const at = url.lastIndexOf('@', end - 1);
  return at >= lead.length ? lead + url.slice(at + 1) : url;
}

/**
 * Tolerant redactor: works on absolute, relative and `{{templated}}` URLs and
 * never throws. Use for the assistant's context block.
 */
export function redactUrlForAi(raw: string, options: UrlRedactionOptions = {}): string {
  let rest = stripUserinfo(raw.trim());
  const hashAt = rest.indexOf('#');
  if (hashAt !== -1) rest = rest.slice(0, hashAt); // drop fragment

  let query: string | undefined;
  const qAt = rest.indexOf('?');
  if (qAt !== -1) {
    query = rest.slice(qAt + 1);
    rest = rest.slice(0, qAt);
  }

  // Optional scheme + `//` authority; strip userinfo (everything up to the LAST '@').
  let prefix = '';
  const authority = /^((?:[A-Za-z][A-Za-z0-9+.-]*:|\{\{[^}]*\}\}:?)?\/\/)([^/]*)/.exec(rest);
  if (authority) {
    const whole = authority[0];
    const lead = authority[1] ?? '';
    const auth = authority[2] ?? '';
    const at = auth.lastIndexOf('@');
    prefix = lead + (at === -1 ? auth : auth.slice(at + 1));
    rest = rest.slice(whole.length);
  }

  const out = prefix + redactPath(rest, options);
  return query === undefined ? out : `${out}?${redactQuery(query)}`;
}

/**
 * Strict redactor for descriptions of tools/sources: an unparseable URL has no
 * trustworthy authority/query boundary, so it is omitted entirely rather than
 * best-effort redacted.
 */
export function redactToolUrl(raw: string, options: UrlRedactionOptions = {}): string {
  let href: string;
  try {
    href = new URL(raw).href;
  } catch {
    return INVALID_URL_PLACEHOLDER;
  }
  return redactUrlForAi(href, options);
}
