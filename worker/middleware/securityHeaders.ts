/**
 * Security headers for the self-host SPA (the Node server serves `dist/web`
 * itself, so Cloudflare Pages' `_headers` never applies). The policy is parsed
 * from the `/*` block of the `_headers` file that ships next to the SPA
 * (`public/_headers` -> `dist/web/_headers`), keeping one source of truth.
 * The visualizer's sandbox page is the one path with its own policy.
 */
import type { MiddlewareHandler } from 'hono';

const VISUALIZER_SANDBOX_BLOCK = '/visualizer-sandbox*';

/**
 * Header names (lowercase) from one path block of a Cloudflare `_headers` file,
 * the global `/*` one by default. A `! Name` line removes the header a broader
 * block sets, and is returned as `null`. Other blocks are ignored.
 */
function parseBlock(text: string, block: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inBlock = raw.trim() === block;
      continue;
    }
    if (!inBlock) continue;
    const removed = /^\s*!\s*(\S+)\s*$/.exec(raw)?.[1];
    if (removed) {
      out[removed.toLowerCase()] = null;
      continue;
    }
    const idx = raw.indexOf(':');
    if (idx < 0) continue;
    const name = raw.slice(0, idx).trim().toLowerCase();
    const value = raw.slice(idx + 1).trim();
    if (name && value) out[name] = value;
  }
  return out;
}

const present = (headers: Record<string, string | null>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter((e): e is [string, string] => e[1] !== null));

/** Security headers for every page: the global `/*` block. Per-path cache rules are ignored. */
export function parseHeadersFile(text: string): Record<string, string> {
  return present(parseBlock(text, '/*'));
}

/** Security headers for the visualizer's sandbox page: the global block with its own on top. */
export function parseVisualizerSandboxHeaders(text: string): Record<string, string> {
  return present({ ...parseBlock(text, '/*'), ...parseBlock(text, VISUALIZER_SANDBOX_BLOCK) });
}

function isHttps(url: string, forwardedProto: string | undefined, trustProxy: boolean): boolean {
  try {
    if (new URL(url).protocol === 'https:') return true;
  } catch {
    /* fall through */
  }
  return trustProxy && forwardedProto?.split(',')[0]?.trim().toLowerCase() === 'https';
}

/**
 * Apply `policy` to every non-`/api` response, or `sandboxPolicy` to the
 * visualizer's sandbox page. HSTS only over (trusted) https.
 */
export function securityHeadersMiddleware(
  policy: Record<string, string>,
  trustProxy: boolean,
  sandboxPolicy: Record<string, string> = policy
): MiddlewareHandler {
  return async (c, next) => {
    await next();
    if (c.req.path === '/api' || c.req.path.startsWith('/api/')) return;
    // Rebuild so headers are mutable even for fetch()/static-file Responses.
    const res = new Response(c.res.body, c.res);
    const https = isHttps(c.req.url, c.req.header('x-forwarded-proto'), trustProxy);
    const headers = c.req.path === '/visualizer-sandbox.html' ? sandboxPolicy : policy;
    for (const [name, value] of Object.entries(headers)) {
      if (name === 'strict-transport-security' && !https) continue;
      res.headers.set(name, value);
    }
    c.res = res;
  };
}
