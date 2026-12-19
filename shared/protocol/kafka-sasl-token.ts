import { presignSigV4Url } from './auth-signer';
import { bytesToBase64, utf8 } from './crypto-utils';

/**
 * Kafka SASL/OAUTHBEARER token sources shared by every backend that dials
 * Kafka (Electron main, the CLI): a refreshing token cache and the AWS MSK
 * IAM token signer (#918). Web Crypto only, no Node `Buffer`.
 *
 * `@platformatic/kafka` calls the SASL `token` provider on every
 * (re)authentication — initial connect, each new broker connection, and the
 * KIP-368 re-auth timer it arms from the broker's `sessionLifetimeMs`. The
 * provider caches the token until less than max(30s, 25% of its lifetime)
 * remains and fetches a fresh one after that, so the library's re-auth (at
 * 0.8 x session lifetime) presents a new token.
 */

/** Minimum refresh lead: never present a token with less than 30s left. */
export const TOKEN_REFRESH_SKEW_MS = 30_000;
/**
 * Proportional refresh lead. `@platformatic/kafka` re-authenticates at 0.8 x the
 * broker's session lifetime (which tracks the token lifetime), so refreshing
 * once less than 25% of the lifetime remains guarantees that re-auth presents a
 * NEW token rather than the one about to expire.
 */
export const TOKEN_REFRESH_FRACTION = 0.25;

/** How long before expiry a token with lifetime `ttlMs` is refreshed. */
export function refreshLeadMs(ttlMs: number): number {
  return Math.max(TOKEN_REFRESH_SKEW_MS, TOKEN_REFRESH_FRACTION * Math.max(0, ttlMs));
}

export interface ExpiringToken {
  value: string;
  /** Epoch ms after which the token is no longer valid. */
  expiresAt: number;
}

/**
 * Wrap a token fetcher in a single-flight cache that serves the cached token
 * until less than {@link refreshLeadMs} of its lifetime remains. Failures are
 * never cached.
 */
export function createRefreshingTokenProvider(
  fetchToken: () => Promise<ExpiringToken>,
  now: () => number = Date.now
): () => Promise<string> {
  let cached: { token: ExpiringToken; refreshAt: number } | undefined;
  let inflight: Promise<string> | undefined;
  return () => {
    if (cached && now() < cached.refreshAt) {
      return Promise.resolve(cached.token.value);
    }
    inflight ??= fetchToken()
      .then((token) => {
        const fetchedAt = now();
        cached = {
          token,
          refreshAt: token.expiresAt - refreshLeadMs(token.expiresAt - fetchedAt),
        };
        return token.value;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
}

/**
 * AWS MSK IAM authentication. `@platformatic/kafka` only negotiates the
 * standard SASL mechanisms, so MSK IAM uses MSK's SASL/OAUTHBEARER variant:
 * the bearer token is a SigV4-presigned `kafka-cluster:Connect` URL (payload
 * hash of an empty body), base64url-encoded without padding — the wire format
 * of AWS's official `aws-msk-iam-sasl-signer-*` libraries. Brokers must expose
 * the IAM listener with SASL/OAUTHBEARER enabled (MSK does on the `SASL_SSL`
 * IAM port, 9098).
 */
export const MSK_IAM_TOKEN_TTL_SECONDS = 900;
export const MSK_IAM_USER_AGENT = 'restura-msk-iam-sasl-signer/1.0';
const MSK_IAM_SERVICE = 'kafka-cluster';
const MSK_IAM_ACTION = 'kafka-cluster:Connect';

/** Already-resolved AWS credentials. Never log them or the token they sign. */
export interface MskIamCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  /** When temporary credentials stop being valid (not used for signing). */
  expiration?: Date | undefined;
}

/**
 * Query order of the token URL: `@smithy/signature-v4`'s presign order (the
 * session token is hoisted before the algorithm), then `User-Agent`, which is
 * not signed and is appended afterwards as the AWS signers do.
 */
const TOKEN_QUERY_ORDER = [
  'Action',
  'X-Amz-Security-Token',
  'X-Amz-Algorithm',
  'X-Amz-Credential',
  'X-Amz-Date',
  'X-Amz-Expires',
  'X-Amz-SignedHeaders',
  'X-Amz-Signature',
];

function base64Url(text: string): string {
  return bytesToBase64(utf8(text)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Sign one MSK IAM OAUTHBEARER token at `nowMs` with explicit credentials. */
export async function generateMskIamToken(
  region: string,
  credentials: MskIamCredentials,
  nowMs: number
): Promise<ExpiringToken> {
  const origin = `https://kafka.${region}.amazonaws.com`;
  const presigned = new URL(
    await presignSigV4Url(
      { method: 'GET', url: `${origin}/?Action=${encodeURIComponent(MSK_IAM_ACTION)}` },
      {
        accessKey: credentials.accessKeyId,
        secretKey: credentials.secretAccessKey,
        ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {}),
        region,
        service: MSK_IAM_SERVICE,
      },
      { expiresIn: MSK_IAM_TOKEN_TTL_SECONDS, now: new Date(nowMs), payloadHash: 'empty-body' }
    )
  );
  const query: string[] = [];
  for (const key of TOKEN_QUERY_ORDER) {
    const value = presigned.searchParams.get(key);
    if (value !== null) query.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  query.push(`User-Agent=${encodeURIComponent(MSK_IAM_USER_AGENT)}`);
  const url = `${origin}/?${query.join('&')}`;
  // The presigned URL is valid for 15 minutes, but never past the temporary
  // credentials' own expiry (minus the refresh skew).
  const urlExpiry = nowMs + MSK_IAM_TOKEN_TTL_SECONDS * 1000;
  const credentialExpiry = credentials.expiration
    ? credentials.expiration.getTime() - TOKEN_REFRESH_SKEW_MS
    : Number.POSITIVE_INFINITY;
  return { value: base64Url(url), expiresAt: Math.min(urlExpiry, credentialExpiry) };
}

/**
 * Refreshing SASL/OAUTHBEARER token provider for MSK IAM. Credentials are
 * re-loaded on every refresh so rotated profile/session credentials apply.
 */
export function createMskIamTokenProvider(
  region: string,
  loadCredentials: () => Promise<MskIamCredentials>,
  now: () => number = Date.now
): () => Promise<string> {
  return createRefreshingTokenProvider(
    async () => generateMskIamToken(region, await loadCredentials(), now()),
    now
  );
}
