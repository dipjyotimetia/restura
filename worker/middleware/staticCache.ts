/**
 * Caching for the self-host SPA. Cloudflare Pages applies the per-path rules in
 * `public/_headers` itself; the Node server has to do it here.
 *
 * - `/assets/*` names contain a content hash, so a browser may keep them for good.
 * - Everything else (index.html above all) keeps its name across releases, so
 *   the browser must ask each time. An ETag of the content makes that a 304.
 *   Last-Modified is not used for it: image layers can give a new release's
 *   file the same or an older timestamp.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import type { MiddlewareHandler } from 'hono';

const IMMUTABLE = 'public, max-age=31536000, immutable';
export const REVALIDATE = 'no-cache';

type StaticEnv = { Variables: { staticFile?: string } };

function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(',')
    .some((tag) => tag.trim().replace(/^W\//, '') === etag || tag.trim() === '*');
}

/** Serve files under `root`, preferring the `.br` / `.gz` copies the Docker build writes. */
export function serveSpaFiles(root: string): MiddlewareHandler[] {
  // The files never change while the server runs, so each is hashed once.
  const etags = new Map<string, Promise<string>>();
  const etagOf = (file: string): Promise<string> => {
    let etag = etags.get(file);
    if (!etag) {
      etag = readFile(file).then(
        (data) => `"${createHash('sha256').update(data).digest('base64url').slice(0, 22)}"`
      );
      etags.set(file, etag);
      etag.catch(() => etags.delete(file));
    }
    return etag;
  };

  const cache: MiddlewareHandler<StaticEnv> = async (c, next) => {
    await next();
    const file = c.get('staticFile');
    if (!file || !c.res.ok) return;
    if (c.req.path.startsWith('/assets/')) {
      c.res.headers.set('Cache-Control', IMMUTABLE);
      return;
    }
    c.res.headers.set('Cache-Control', REVALIDATE);
    const etag = await etagOf(file).catch(() => undefined);
    if (!etag) return;
    c.res.headers.set('ETag', etag);
    if (c.res.status !== 200 || !matches(c.req.header('if-none-match'), etag)) return;
    const headers = new Headers(c.res.headers);
    headers.delete('Content-Length');
    await c.res.body?.cancel();
    c.res = undefined;
    c.res = new Response(null, { status: 304, headers });
  };

  const files = serveStatic<StaticEnv>({
    root,
    precompressed: true,
    onFound: (file, c) => c.set('staticFile', file),
  });
  return [cache as MiddlewareHandler, files as MiddlewareHandler];
}
