/**
 * Security headers for the self-host SPA (the Node server serves `dist/web`
 * itself, so Cloudflare Pages' `_headers` never applies). The policy is parsed
 * from the `/*` block of the `_headers` file that ships next to the SPA
 * (`public/_headers` -> `dist/web/_headers`), keeping one source of truth.
 */
import type { MiddlewareHandler } from 'hono';

/**
 * Header names (lowercase) from the global `/*` block of a Cloudflare
 * `_headers` file. Per-path blocks (cache rules etc.) are ignored.
 */
export function parseHeadersFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inGlobal = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inGlobal = raw.trim() === '/*';
      continue;
    }
    if (!inGlobal) continue;
    const idx = raw.indexOf(':');
    if (idx < 0) continue;
    const name = raw.slice(0, idx).trim().toLowerCase();
    const value = raw.slice(idx + 1).trim();
    if (name && value) out[name] = value;
  }
  return out;
}

function isHttps(url: string, forwardedProto: string | undefined, trustProxy: boolean): boolean {
  try {
    if (new URL(url).protocol === 'https:') return true;
  } catch {
    /* fall through */
  }
  return trustProxy && forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/** Apply `policy` to every non-`/api` response. HSTS only over (trusted) https. */
export function securityHeadersMiddleware(
  policy: Record<string, string>,
  trustProxy: boolean
): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.req.path === '/api' || c.req.path.startsWith('/api/')) return;
    // Rebuild so headers are mutable even for fetch()/static-file Responses.
    const res = new Response(c.res.body, c.res);
    const https = isHttps(c.req.url, c.req.header('x-forwarded-proto'), trustProxy);
    for (const [name, value] of Object.entries(policy)) {
      if (name === 'strict-transport-security' && !https) continue;
      res.headers.set(name, value);
    }
    c.res = res;
  };
}
