import { S3Error } from '@shared/sync/s3';

/**
 * DNS pinning fails two ways. A guard rejection (metadata, private or blocked
 * address) is a plain Error with no `code`: that is "not allowed". A DNS or
 * socket failure carries a Node error code (ENOTFOUND, EAI_AGAIN, ECONNREFUSED…),
 * or resolves to no records: that is an unreachable endpoint, not a policy
 * decision. Only the code is reported for those, never the host or URL.
 */
export function pinningError(error: unknown): S3Error {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && /^E[A-Z_]+$/.test(code)) {
    return new S3Error('http', `Could not reach the bucket endpoint (${code}).`);
  }
  const message = error instanceof Error ? error.message : '';
  if (/^DNS resolution returned no records/.test(message)) {
    return new S3Error('http', 'Could not reach the bucket endpoint (no DNS records).');
  }
  return new S3Error('invalid-config', `The endpoint is not allowed: ${message || 'blocked'}.`);
}
