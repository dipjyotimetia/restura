/**
 * Wire contract and size caps for share links (ADR 0047 phase 3). No heavy
 * imports: the Worker's share store depends on this file alone.
 */
import type { EncryptedEnvelopeV1 } from '../sync/crypto';

/** Ciphertext cap (raw bytes). Base64url-encoded it is ~1.4 MB of JSON. */
export const MAX_SHARE_CIPHERTEXT_BYTES = 1024 * 1024;
/** Decompressed cap: a zip-bomb guard applied while inflating. */
export const MAX_SHARE_DECOMPRESSED_BYTES = 10 * 1024 * 1024;

export const SHARE_TTLS = {
  '1d': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
} as const;
export type ShareTtl = keyof typeof SHARE_TTLS;
export const SHARE_TTL_VALUES = Object.keys(SHARE_TTLS) as ShareTtl[];

export const SHARE_DELETE_TOKEN_HEADER = 'X-Restura-Delete-Token';
/** POST body cap: a 1 MB ciphertext is ~1.4 MB as base64url, plus JSON framing. */
export const SHARE_MAX_REQUEST_BYTES = 1_500_000;
export const SHARE_NOT_ENABLED_ERROR = 'sharing not enabled';
/** An expired share keeps answering 410 (not 404) for this long before the sweep removes it. */
export const SHARE_TOMBSTONE_MS = 7 * 24 * 60 * 60 * 1000;

/** Machine-readable `code` on `/api/share` error bodies, so relayed errors keep their type. */
export type ShareErrorBodyCode = 'not-found' | 'expired' | 'not-enabled';
export const SHARE_ERROR_STATUS: Record<ShareErrorBodyCode, 404 | 410 | 501> = {
  'not-found': 404,
  expired: 410,
  'not-enabled': 501,
};

export interface ShareCreateRequest {
  envelope: EncryptedEnvelopeV1;
  ttl: ShareTtl;
}

export interface ShareCreateResponse {
  id: string;
  /** Shown once; the server stores only its SHA-256. */
  deleteToken: string;
  expiresAt: string;
}
