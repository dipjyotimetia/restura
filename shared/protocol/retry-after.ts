/** Seconds from a `Retry-After` header (delta-seconds or HTTP-date), if any. */
export function retryAfterSeconds(
  headers: Record<string, string | string[]> | Headers | undefined
): number | undefined {
  const entries = headers instanceof Headers ? [...headers] : Object.entries(headers ?? {});
  const field = entries.find(([name]) => name.toLowerCase() === 'retry-after')?.[1];
  const raw = Array.isArray(field) ? field[0] : field;
  if (raw === undefined) return undefined;
  if (/^\d+$/.test(raw.trim())) return Number(raw.trim());
  const date = Date.parse(raw);
  return Number.isNaN(date) ? undefined : Math.max(0, (date - Date.now()) / 1000);
}
