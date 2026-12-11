/**
 * Cloudflare Access verification for `REQUIRE_CF_ACCESS`.
 *
 * Trust comes only from the signed `Cf-Access-Jwt-Assertion`: its signature against
 * the team's published keys, its issuer, audience and validity window. Uses Web
 * Crypto, so the Worker and the Node entry run the same code with no dependency.
 */
import type { Env } from '../env';

export interface CfAccessConfig {
  /** `https://<team>.cloudflareaccess.com`: built here, so never an arbitrary host. */
  issuer: string;
  audience: string;
}

const TEAM_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_ASSERTION_LENGTH = 16 * 1024;
const CLOCK_SKEW_SECONDS = 60;
const KEY_TTL_MS = 10 * 60 * 1000;
/** An unknown `kid` refreshes at most this often, so it can't drive a fetch per request. */
const MIN_REFRESH_MS = 60 * 1000;
/**
 * After a failed key fetch, wait this long before the next try. Short, so one
 * blip does not refuse every request for a minute; long enough that an outage
 * cannot drive a fetch per request.
 */
const FAILURE_BACKOFF_MS = 5 * 1000;
/**
 * A key already used for verification keeps working this long past its TTL
 * while the certs endpoint is failing (stale-if-error). Access rotates keys
 * every six weeks and publishes the next one in advance, so a day is safe.
 */
const MAX_STALE_MS = 24 * 60 * 60 * 1000;
const CERTS_TIMEOUT_MS = 5000;

interface AccessAlgorithm {
  /** The JWK `kty` a key must have to be imported for this algorithm. */
  kty: string;
  importParams: { name: string; hash: string };
  verifyParams: { name: string };
}

/**
 * Explicit allowlist of JWS algorithms Access assertions may use: anything not
 * listed here is rejected (`none`, HS*, ES*, ...). Only RS256 is enabled today.
 * Crypto-agility: ML-DSA (FIPS 204) entries can be added here once Cloudflare
 * issues PQ-signed Access tokens and the Workers runtime supports them.
 */
const ALGORITHMS: ReadonlyMap<string, AccessAlgorithm> = new Map([
  [
    'RS256',
    {
      kty: 'RSA',
      importParams: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      verifyParams: { name: 'RSASSA-PKCS1-v1_5' },
    },
  ],
]);

const keyId = (kid: string, alg: string) => `${alg}:${kid}`;

/** The team's issuer and audience, or null when either is missing or unusable. */
export function readCfAccessConfig(
  env: Pick<Env, 'CF_ACCESS_TEAM_DOMAIN' | 'CF_ACCESS_AUD'>
): CfAccessConfig | null {
  const audience = env.CF_ACCESS_AUD?.trim();
  const team = env.CF_ACCESS_TEAM_DOMAIN?.trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
    .replace(/\.cloudflareaccess\.com$/, '');
  if (!audience || !team || !TEAM_NAME.test(team)) return null;
  return { issuer: `https://${team}.cloudflareaccess.com`, audience };
}

interface KeySet {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

const keySets = new Map<string, KeySet>();
const inFlight = new Map<string, Promise<KeySet>>();
const lastFailure = new Map<string, number>();

/** For tests. */
export function resetCfAccessKeyCache(): void {
  keySets.clear();
  inFlight.clear();
  lastFailure.clear();
}

async function fetchKeySet(issuer: string): Promise<KeySet> {
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, {
    // `error` throws on workerd. A manual 3xx fails the `ok` check below.
    redirect: 'manual',
    signal: AbortSignal.timeout(CERTS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Access certs returned ${response.status}`);
  const body = (await response.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid) continue;
    const { kid, ...material } = jwk;
    for (const [alg, spec] of ALGORITHMS) {
      if (jwk.kty !== spec.kty) continue;
      // A JWK that names its own algorithm is only usable for that one.
      if (jwk.alg !== undefined && jwk.alg !== alg) continue;
      keys.set(
        keyId(kid, alg),
        await crypto.subtle.importKey('jwk', material, spec.importParams, false, ['verify'])
      );
    }
  }
  return { keys, fetchedAt: Date.now() };
}

/** One fetch at a time per team, and none for a while after one failed. */
function refreshKeySet(issuer: string): Promise<KeySet> {
  const failedAt = lastFailure.get(issuer);
  if (failedAt !== undefined && Date.now() - failedAt < FAILURE_BACKOFF_MS) {
    return Promise.reject(new Error('Access certs recently unavailable'));
  }
  const pending = inFlight.get(issuer);
  if (pending) return pending;
  const fetching = fetchKeySet(issuer)
    .then((fresh) => {
      keySets.set(issuer, fresh);
      lastFailure.delete(issuer);
      return fresh;
    })
    .catch((error: unknown) => {
      lastFailure.set(issuer, Date.now());
      throw error;
    })
    .finally(() => inFlight.delete(issuer));
  inFlight.set(issuer, fetching);
  return fetching;
}

async function findKey(issuer: string, kid: string, alg: string): Promise<CryptoKey | undefined> {
  const cached = keySets.get(issuer);
  const age = cached ? Date.now() - cached.fetchedAt : Number.POSITIVE_INFINITY;
  const id = keyId(kid, alg);
  const key = cached?.keys.get(id);
  if (key && age < KEY_TTL_MS) return key;
  // A known key past its TTL refreshes; so does an unknown one, but rate-limited.
  if (!cached || age >= (key ? KEY_TTL_MS : MIN_REFRESH_MS)) {
    try {
      return (await refreshKeySet(issuer)).keys.get(id);
    } catch (error) {
      // Stale-if-error: a certs outage must not refuse users whose key we
      // already hold. An unknown key id still cannot be judged ('unavailable').
      if (key && age < KEY_TTL_MS + MAX_STALE_MS) return key;
      throw error;
    }
  }
  return key;
}

function decodeBytes(segment: string): Uint8Array<ArrayBuffer> {
  const binary = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson(segment: string): Record<string, unknown> | null {
  const value: unknown = JSON.parse(new TextDecoder().decode(decodeBytes(segment)));
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function claimsAreValid(claims: Record<string, unknown>, config: CfAccessConfig): boolean {
  const { iss, aud, exp, nbf } = claims;
  const now = Date.now() / 1000;
  if (iss !== config.issuer) return false;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(config.audience)) return false;
  if (typeof exp !== 'number' || exp + CLOCK_SKEW_SECONDS <= now) return false;
  if (nbf !== undefined && (typeof nbf !== 'number' || nbf - CLOCK_SKEW_SECONDS > now)) {
    return false;
  }
  return true;
}

/**
 * Outcome of checking an Access assertion. `unavailable` means the signing
 * keys could not be fetched, so the assertion could not be judged at all: an
 * outage of the certs endpoint, not a failed login.
 */
export type CfAccessVerdict = 'valid' | 'invalid' | 'unavailable';

/** `valid` only for a correctly signed, current assertion for this team and audience. */
export async function checkCfAccessAssertion(
  assertion: string | undefined,
  config: CfAccessConfig
): Promise<CfAccessVerdict> {
  if (!assertion || assertion.length > MAX_ASSERTION_LENGTH) return 'invalid';
  const [header, payload, signature, extra] = assertion.split('.');
  if (!header || !payload || !signature || extra !== undefined) return 'invalid';
  let head: Record<string, unknown> | null;
  let claims: Record<string, unknown> | null;
  try {
    head = decodeJson(header);
    claims = decodeJson(payload);
  } catch {
    return 'invalid';
  }
  const spec = typeof head?.alg === 'string' ? ALGORITHMS.get(head.alg) : undefined;
  if (!head || !spec || typeof head.alg !== 'string' || typeof head.kid !== 'string') {
    return 'invalid';
  }
  if (!claims || !claimsAreValid(claims, config)) return 'invalid';
  let key: CryptoKey | undefined;
  try {
    key = await findKey(config.issuer, head.kid, head.alg);
  } catch {
    // Unreachable or unusable certs endpoint: nothing can be verified.
    return 'unavailable';
  }
  if (!key) return 'invalid';
  try {
    const ok = await crypto.subtle.verify(
      spec.verifyParams,
      key,
      decodeBytes(signature),
      new TextEncoder().encode(`${header}.${payload}`)
    );
    return ok ? 'valid' : 'invalid';
  } catch {
    // Malformed signature: an unverified caller is refused.
    return 'invalid';
  }
}
