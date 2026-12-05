/**
 * Python source literal for a JSON value: `null`/`true`/`false` become
 * `None`/`True`/`False`; strings use JSON escapes, which Python accepts in a
 * double-quoted literal.
 */
export function pythonLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'None';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(', ')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${JSON.stringify(k)}: ${pythonLiteral(v)}`
    );
    return `{${entries.join(', ')}}`;
  }
  return JSON.stringify(String(value));
}

/** Upper-snake environment-variable name for a credential key (`api-key` → `API_KEY`). */
export function envVarName(prefix: string, key: string): string {
  const slug = key
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return slug ? `${prefix}_${slug}` : prefix;
}
