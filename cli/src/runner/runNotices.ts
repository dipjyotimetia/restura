import type { LoadedRequest } from './collectionLoader.js';

/**
 * The CLI does not apply the per-request HTTP version preference (#864, a
 * desktop-only setting): undici negotiates the protocol as usual. Returns the
 * one warning to print for a run, or undefined when no request forces one.
 */
export function httpVersionWarning(requests: readonly LoadedRequest[]): string | undefined {
  const forced = requests.filter((r) => {
    if (r.type !== 'http') return false;
    const v = r.request.settings?.httpVersion;
    return v !== undefined && v !== 'auto';
  }).length;
  if (forced === 0) return undefined;
  const noun = forced === 1 ? '1 request sets' : `${forced} requests set`;
  return (
    `[restura] WARNING: ${noun} an httpVersion preference that the CLI does not apply; ` +
    'the protocol is negotiated as usual. Use the desktop app to force HTTP/1.1, HTTP/2 or h2c.\n'
  );
}

/**
 * A saved MCP request's roots answer a server's `roots/list`, which only the
 * desktop app does. Returns the one notice to print for a run.
 */
export function mcpRootsWarning(requests: readonly LoadedRequest[]): string | undefined {
  // A stdio request is refused anyway, with its own reason.
  const [first, ...rest] = requests.filter(
    (r) => r.type === 'mcp' && r.request.transport !== 'stdio' && r.request.roots?.length
  );
  if (!first) return undefined;
  const more = rest.length > 0 ? ` (and ${rest.length} more)` : '';
  return (
    `[restura] WARNING: the roots saved on MCP request "${first.request.name}"${more} are not sent; ` +
    'the CLI offers servers no roots. Use the desktop app for a server that asks for them.\n'
  );
}
