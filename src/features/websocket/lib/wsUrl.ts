/** `ws:` / `wss:` URL check before a connect (both transports). */
export function validateWebSocketUrl(url: string): { valid: boolean; error?: string } {
  if (!url?.trim()) {
    return { valid: false, error: 'URL is required' };
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return {
        valid: false,
        error: `Invalid protocol "${parsed.protocol}". URL must start with ws:// or wss://`,
      };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
}

/**
 * Browsers hide why a WebSocket handshake failed (close 1006 before `open`,
 * with an opaque `error` event). List the likely causes so the user has
 * somewhere to start instead of a bare "WebSocket error occurred".
 */
export function describeWebSocketHandshakeFailure(url: string): string {
  const secure = url.trim().toLowerCase().startsWith('wss:');
  const causes = [
    'the host is unreachable or nothing is listening on that port (check the URL, VPN, firewall)',
    ...(secure
      ? [
          'the TLS certificate is untrusted, expired or for another host (open the https:// URL in a tab to check)',
        ]
      : []),
    'the server rejected the handshake, e.g. an Origin check, auth, or a path that is not a WebSocket endpoint',
    'the target is a private or local network address the browser blocks; the desktop app can reach it',
  ];
  return `Could not open the WebSocket to ${url}. The browser does not report why; likely causes:\n${causes
    .map((c) => `• ${c}`)
    .join('\n')}`;
}
