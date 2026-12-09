/**
 * URL userinfo (`https://user:pass@host/`) handling for the HTTP proxy core.
 *
 * Credentials in a URL never go on the wire as part of it: undici's
 * `request()` (Electron, CLI) silently drops them, while `fetch()` (self-host,
 * Worker) refuses the URL with an error that echoes the password. Every backend
 * strips them here instead, and the proxy turns them into a Basic
 * `Authorization` header (curl / Postman behaviour) when nothing else
 * authenticates the request.
 */

export interface UrlUserinfo {
  /** The URL without `user:pass@`. */
  url: string;
  /** Percent-decoded username (may be empty). */
  username: string;
  /** Percent-decoded password (may be empty). */
  password: string;
}

// Scheme + `//` + authority up to the LAST `@` before the path/query/fragment
// (WHATWG splits userinfo on the last `@`; the greedy class backtracks to it).
const USERINFO_RE = /^(\s*[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/?#\\]*@/;

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * Split the userinfo off `url`, or `null` when it carries none (or does not
 * parse). The rest of the URL keeps its bytes as given — `encodeUrl: false`
 * wire URLs stay raw — unless only a WHATWG re-serialization can drop the
 * credentials (an unusual spelling such as `http:user:pass@host`).
 */
export function splitUrlUserinfo(url: string): UrlUserinfo | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.username && !parsed.password) return null;
  const username = decode(parsed.username);
  const password = decode(parsed.password);

  const stripped = url.replace(USERINFO_RE, '$1');
  if (stripped !== url) {
    try {
      const check = new URL(stripped);
      if (!check.username && !check.password) return { url: stripped, username, password };
    } catch {
      // fall through to the re-serialized form
    }
  }
  parsed.username = '';
  parsed.password = '';
  return { url: parsed.toString(), username, password };
}
