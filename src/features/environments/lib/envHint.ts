import type { Environment } from '@/types';

/**
 * Surface a "host"-like variable so an environment's row can
 * hint at what an environment points at (api.example.com etc.).
 *
 * The variable-name list is the union of what earlier implementations
 * recognised, so existing collections keep their host hint.
 */
const HOST_KEYS = new Set([
  'host',
  'baseurl',
  'base_url',
  'apihost',
  'api_host',
  'url',
  'api_url',
  'apiurl',
]);

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/-/g, '_');
}

/**
 * Return the host portion of the env's "host-like" variable, or `null` if
 * none is present. Strips protocol, falls back to the raw value if URL
 * parsing fails (e.g. `{{api}}.example.com` template strings).
 */
export function envHostHint(env: Environment | null | undefined): string | null {
  if (!env) return null;
  const match = env.variables.find((v) => v.enabled && HOST_KEYS.has(normaliseKey(v.key)));
  if (!match?.value) return null;
  try {
    return new URL(match.value).host;
  } catch {
    return match.value.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  }
}
