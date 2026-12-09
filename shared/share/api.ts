/**
 * Wire contract for the opt-in share store (`/api/share`, ADR 0047 phase 3).
 * The server only ever sees an `EncryptedEnvelopeV1`; keys never reach it.
 */
import { type EncryptedEnvelopeV1, parseEnvelope, SyncCryptoError } from '../sync/crypto';
import { openShareBundle, ShareError } from './bundle';
import { type ShareLinkParts, shareApiUrl } from './url';

export type { EncryptedEnvelopeV1 } from '../sync/crypto';
export * from './contract';

/**
 * Decrypt a downloaded share body (the GET response text) with the URL key.
 * Envelope parsing is strict (unknown fields refused).
 */
export async function openShareResponse(body: string, key: string): Promise<string> {
  let envelope: EncryptedEnvelopeV1;
  try {
    envelope = parseEnvelope(body);
  } catch (error) {
    throw new ShareError(
      'bad-envelope',
      error instanceof SyncCryptoError ? error.message : 'Not a share envelope.'
    );
  }
  return openShareBundle(envelope, key);
}

/**
 * Download and decrypt a share link with a caller-supplied text fetcher (each
 * backend passes its SSRF-guarded download). Only the id goes over the wire.
 */
export async function downloadShareCollection(
  parts: ShareLinkParts,
  fetchText: (url: string) => Promise<string>
): Promise<string> {
  const body = await fetchText(shareApiUrl(parts));
  return openShareResponse(body, parts.key);
}
