/**
 * Wire contract for the opt-in share store (`/api/share`, ADR 0047 phase 3).
 * The server only ever sees an `EncryptedEnvelopeV1`; keys never reach it.
 */
import { type EncryptedEnvelopeV1, parseEnvelope, SyncCryptoError } from '../sync/crypto';
import { openShareBundle, ShareError } from './bundle';
import { SHARE_ERROR_STATUS, type ShareErrorBodyCode } from './contract';
import { type ShareLinkParts, shareApiUrl } from './url';

export type { EncryptedEnvelopeV1 } from '../sync/crypto';
export * from './contract';

const STATUS_ERRORS: Record<number, () => ShareError> = {
  404: () => new ShareError('not-found', 'This share link does not exist.'),
  410: () => new ShareError('expired', 'This share link has expired or was revoked.'),
  501: () => new ShareError('not-enabled', 'Sharing is not enabled on this server.'),
};

/** The one user-facing error for a share-server status, on every backend. */
export function shareErrorForStatus(status: number): ShareError | null {
  return STATUS_ERRORS[status]?.() ?? null;
}

/**
 * Normalises a download failure. Remote-import paths report a status only in
 * their message (`… HTTP 410.`); map it back so a share on another origin
 * fails with the same type and text as one on this origin.
 */
export function toShareError(error: unknown): ShareError {
  if (error instanceof ShareError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const status = /\bHTTP (\d{3})\b/.exec(message)?.[1];
  return (
    (status ? shareErrorForStatus(Number(status)) : null) ??
    new ShareError('network', message || 'Could not download the share.')
  );
}

/** A relayed `/api/share` error body (`{error, code}`) instead of an envelope. */
function errorFromBody(body: string): ShareError | null {
  try {
    const raw = JSON.parse(body) as { code?: unknown; v?: unknown };
    if (raw && typeof raw === 'object' && raw.v === undefined && typeof raw.code === 'string') {
      const status = SHARE_ERROR_STATUS[raw.code as ShareErrorBodyCode];
      return status ? shareErrorForStatus(status) : null;
    }
  } catch {
    /* not JSON: the envelope parser reports it */
  }
  return null;
}

/**
 * Decrypt a downloaded share body (the GET response text) with the URL key.
 * Envelope parsing is strict (unknown fields refused).
 */
export async function openShareResponse(body: string, key: string): Promise<string> {
  const relayed = errorFromBody(body);
  if (relayed) throw relayed;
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
  let body: string;
  try {
    body = await fetchText(shareApiUrl(parts));
  } catch (error) {
    throw toShareError(error);
  }
  return openShareResponse(body, parts.key);
}
