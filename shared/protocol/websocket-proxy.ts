/**
 * Shared WebSocket protocol primitives. Backend-agnostic.
 *
 * Contains `validateWsUrl` (the SSRF + scheme gate used by the Worker and
 * Electron handlers).
 *
 * Transport today: on Web the renderer connects browser-direct; on Desktop it
 * goes through IPC (`window.electron.websocket`). The Worker also exposes
 * `/api/ws-ticket` and `/api/ws` as a documented interface for self-hosters;
 * the renderer does not currently use them.
 */

import { validateURL } from './url-validation';

export interface WsValidationOptions {
  allowLocalhost: boolean;
  /** Self-hosted opt-in for RFC 1918 / link-local / CGNAT WebSocket targets. */
  allowPrivateIPs?: boolean;
}

/** SSRF + scheme gate shared by Worker handler and Electron handler. */
export function validateWsUrl(
  url: string,
  opts: WsValidationOptions
): { ok: true; url: URL } | { ok: false; error: string } {
  const v = validateURL(url, {
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIPs: opts.allowPrivateIPs === true,
    allowedSchemes: ['ws:', 'wss:'],
  });
  if (!v.valid) return { ok: false, error: v.error ?? 'invalid url' };
  return { ok: true, url: new URL(url) };
}
