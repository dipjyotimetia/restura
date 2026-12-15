/** Socket.IO handshake auth JSON (SIO-4), shared by the connect form, guard and connect. */

export type ParsedAuthJson =
  | { ok: true; auth: Record<string, unknown> }
  | { ok: false; error: string };

/** Parse handshake auth JSON (SIO-4). Socket.IO requires a plain object. */
export function parseAuthJson(text: string): ParsedAuthJson {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, auth: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Auth payload must be a JSON object' };
  }
  return { ok: true, auth: parsed as Record<string, unknown> };
}
