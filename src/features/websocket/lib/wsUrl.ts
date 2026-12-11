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
