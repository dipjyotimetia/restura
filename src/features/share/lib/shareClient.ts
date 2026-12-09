/**
 * Renderer side of share links (ADR 0047 phase 3). Encryption and URL format
 * live in `@shared/share`; this module only moves ciphertext:
 *
 * - create/revoke talk to this deployment's `/api/share` (Worker or self-host);
 * - opening downloads ciphertext same-origin directly, else through the
 *   existing SSRF-guarded remote-import path (Worker `/api/import/fetch` on
 *   web, the Electron `deepLinks.fetchImport` IPC on desktop). Only the share
 *   id is ever sent; the key stays in this renderer.
 */
import {
  type EncryptedEnvelopeV1,
  openShareResponse,
  SHARE_DELETE_TOKEN_HEADER,
  SHARE_NOT_ENABLED_ERROR,
  type ShareCreateResponse,
  ShareError,
  type ShareLinkParts,
  type ShareTtl,
  shareApiUrl,
} from '@shared/share';
import { fetchRemoteArtifact } from '@/components/shared/import-dialog-data';
import { isElectron, workerAuthHeaders, workerBaseUrl } from '@/lib/shared/platform';

/** Origin a share link created here points at (`null` when this app has no share server). */
export function shareServerOrigin(): string | null {
  const base = workerBaseUrl();
  if (base) {
    try {
      return new URL(base).origin;
    } catch {
      return null;
    }
  }
  // Desktop without a configured server has nowhere to upload.
  if (isElectron() || typeof window === 'undefined') return null;
  return window.location.origin;
}

/** API base for an origin: this app's own server uses its configured base URL. */
function apiBaseFor(origin: string): string | null {
  if (origin === shareServerOrigin()) return workerBaseUrl();
  return null;
}

async function errorFrom(response: Response): Promise<ShareError> {
  let message = '';
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') message = body.error;
  } catch {
    /* non-JSON error body */
  }
  if (response.status === 501 || message === SHARE_NOT_ENABLED_ERROR) {
    return new ShareError('not-enabled', 'Sharing is not enabled on this server.');
  }
  if (response.status === 404)
    return new ShareError('not-found', 'This share link does not exist.');
  if (response.status === 410) {
    return new ShareError('expired', 'This share link has expired or was revoked.');
  }
  if (response.status === 413) return new ShareError('too-large', message || 'Too large to share.');
  return new ShareError('network', message || `Share server answered HTTP ${response.status}.`);
}

export async function uploadShare(
  envelope: EncryptedEnvelopeV1,
  ttl: ShareTtl
): Promise<ShareCreateResponse & { origin: string }> {
  const origin = shareServerOrigin();
  if (!origin) {
    throw new ShareError(
      'not-enabled',
      'No share server is configured for this app. Use "Export encrypted share file" instead.'
    );
  }
  let response: Response;
  try {
    response = await fetch(`${workerBaseUrl()}/api/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...workerAuthHeaders() },
      body: JSON.stringify({ envelope, ttl }),
    });
  } catch {
    throw new ShareError('network', 'Could not reach the share server.');
  }
  if (response.status !== 201) throw await errorFrom(response);
  const body = (await response.json()) as ShareCreateResponse;
  return { ...body, origin };
}

export async function revokeShare(origin: string, id: string, deleteToken: string): Promise<void> {
  const base = apiBaseFor(origin);
  if (base === null) {
    throw new ShareError('network', 'This link was created against a different server.');
  }
  const response = await fetch(`${base}/api/share/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { [SHARE_DELETE_TOKEN_HEADER]: deleteToken, ...workerAuthHeaders() },
  });
  // Already gone counts as revoked.
  if (response.status === 204 || response.status === 404 || response.status === 410) return;
  throw await errorFrom(response);
}

async function fetchShareBody(parts: ShareLinkParts): Promise<string> {
  const base = apiBaseFor(parts.origin);
  if (base !== null) {
    let response: Response;
    try {
      response = await fetch(`${base}/api/share/${encodeURIComponent(parts.id)}`, {
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new ShareError('network', 'Could not reach the share server.');
    }
    if (!response.ok) throw await errorFrom(response);
    return response.text();
  }
  // Another server: the guarded remote-import download (HTTPS, public hosts only).
  return fetchRemoteArtifact(shareApiUrl(parts));
}

/** Download + decrypt. Returns OpenCollection YAML for the import review; never imports. */
export async function openShareLink(parts: ShareLinkParts): Promise<string> {
  return openShareResponse(await fetchShareBody(parts), parts.key);
}

/** Saves the envelope as `<name>.restura-share.json` (the `{kind:'file'}` share target). */
export function downloadShareFile(envelope: EncryptedEnvelopeV1, collectionName: string): void {
  const safe =
    collectionName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'collection';
  const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${safe}.restura-share.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Renderer events that route a share link into the import review dialog. */
export const SHARE_LINK_IMPORT_EVENT = 'restura:share-link-import';
export const SHARE_COLLECTION_EVENT = 'restura:share-collection';

export function requestShareImport(parts: ShareLinkParts): void {
  window.dispatchEvent(new CustomEvent(SHARE_LINK_IMPORT_EVENT, { detail: parts }));
}
