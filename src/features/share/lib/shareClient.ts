/**
 * Renderer side of share links (ADR 0047 phase 3). Encryption and URL format
 * live in `@shared/share`; this module only moves ciphertext:
 *
 * - create/revoke talk to this deployment's `/api/share` (Worker or self-host);
 * - opening this app's own links fetches its API directly; others go through an
 *   SSRF-guarded download: on web the Worker's `/api/import/fetch` (public
 *   origins only), on desktop the `deepLinks.fetchShare` IPC. A link the user
 *   pasted honours their Security settings (Allow localhost / Allow private
 *   IPs) so a self-host share on the LAN opens, as with the CLI's --allow-*
 *   flags; a `restura://share` deep link stays public HTTPS only. Only the
 *   share id is ever sent; the key stays in this renderer.
 */
import {
  downloadShareCollection,
  type EncryptedEnvelopeV1,
  openShareResponse,
  SHARE_DELETE_TOKEN_HEADER,
  type ShareCreateResponse,
  ShareError,
  type ShareImportRequest,
  type ShareLinkParts,
  type ShareLinkSource,
  type ShareTtl,
  shareErrorForStatus,
} from '@shared/share';
import { fetchRemoteArtifact } from '@/components/shared/import-dialog-data';
import {
  getElectronAPI,
  isElectron,
  workerAuthHeaders,
  workerBaseUrl,
} from '@/lib/shared/platform';
import { useSettingsStore } from '@/store/useSettingsStore';

function configuredApiOrigin(): string | null {
  const base = workerBaseUrl();
  if (!base) return null;
  try {
    return new URL(base).origin;
  } catch {
    return null;
  }
}

/**
 * Origin share links created here point at: the origin that serves this web
 * app. Desktop has no web origin; it uses VITE_WORKER_URL for both app and API
 * when set, and otherwise has no share server (`null`: share files only).
 */
export function shareAppOrigin(): string | null {
  if (isElectron() || typeof window === 'undefined') return configuredApiOrigin();
  return window.location.origin;
}

/** Origin answering `/api/share` for this app: VITE_WORKER_URL, else same-origin. */
export function shareApiOrigin(): string | null {
  return configuredApiOrigin() ?? shareAppOrigin();
}

/** API base for a link's app origin when it is this app (`''` = same-origin), else null. */
function ownApiBase(origin: string): string | null {
  return origin === shareAppOrigin() ? workerBaseUrl() : null;
}

async function errorFrom(response: Response): Promise<ShareError> {
  let message = '';
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') message = body.error;
  } catch {
    /* non-JSON error body */
  }
  const known = shareErrorForStatus(response.status);
  if (known) return known;
  if (response.status === 413) return new ShareError('too-large', message || 'Too large to share.');
  return new ShareError('network', message || `Share server answered HTTP ${response.status}.`);
}

export async function uploadShare(
  envelope: EncryptedEnvelopeV1,
  ttl: ShareTtl
): Promise<ShareCreateResponse & { origin: string; api?: string }> {
  const origin = shareAppOrigin();
  const api = shareApiOrigin();
  if (!origin || !api) {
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
  return { ...body, origin, ...(api !== origin ? { api } : {}) };
}

export async function revokeShare(origin: string, id: string, deleteToken: string): Promise<void> {
  const base = ownApiBase(origin);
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

/**
 * Download + decrypt. Returns OpenCollection YAML for the import review; never
 * imports. `source` is where the link came from: a deep link downloads from
 * public HTTPS origins only, a link the user pasted honours their settings.
 */
export async function openShareLink(
  parts: ShareLinkParts,
  source: ShareLinkSource = 'user'
): Promise<string> {
  const base = ownApiBase(parts.origin);
  if (base !== null) {
    // This app's own link: its configured API (VITE_WORKER_URL) or same-origin.
    let response: Response;
    try {
      response = await fetch(`${base}/api/share/${encodeURIComponent(parts.id)}`, {
        headers: { Accept: 'application/json' },
      });
    } catch {
      throw new ShareError('network', 'Could not reach the share server.');
    }
    if (!response.ok) throw await errorFrom(response);
    return openShareResponse(await response.text(), parts.key);
  }
  // Another Restura instance (its a= API origin when split). Errors keep their type.
  return downloadShareCollection(parts, (url) => fetchShareCiphertext(url, source));
}

const PUBLIC_ONLY = { allowLocalhost: false, allowPrivateIPs: false } as const;

/**
 * Desktop: main's share download, with the user's Security settings (same
 * defaults as HTTP requests and bucket sync) for a link they pasted, public
 * HTTPS only for a deep link (main enforces it too). Web: the Worker's remote
 * import, public origins only.
 */
async function fetchShareCiphertext(url: string, source: ShareLinkSource): Promise<string> {
  const fetchShare = getElectronAPI()?.deepLinks?.fetchShare;
  if (!fetchShare) return fetchRemoteArtifact(url);
  const settings = useSettingsStore.getState().settings;
  const network =
    source === 'deep-link'
      ? PUBLIC_ONLY
      : {
          allowLocalhost: settings.allowLocalhost !== false,
          allowPrivateIPs: settings.allowPrivateIPs === true,
        };
  const result = await fetchShare(url, { ...network }, source);
  if (!result.ok) throw new Error(result.error);
  return result.text;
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

export function requestShareImport(parts: ShareLinkParts, source: ShareLinkSource): void {
  const detail: ShareImportRequest = { parts, source };
  window.dispatchEvent(new CustomEvent(SHARE_LINK_IMPORT_EVENT, { detail }));
}
