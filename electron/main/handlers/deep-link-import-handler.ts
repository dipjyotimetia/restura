import { executeHttpProxy } from '@shared/protocol/http-proxy';
import type { Fetcher } from '@shared/protocol/types';
import { validateURL } from '@shared/protocol/url-validation';
import { SHARE_ID_PATTERN } from '@shared/share/url';
import { ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { createValidatedHandler } from '../ipc/ipc-validators';
import { makePinnedFetcher } from './fetch-fetcher';

const ImportUrlSchema = z.object({ url: z.string().min(1).max(4096) }).strict();
const ShareDownloadSchema = z
  .object({
    url: z.string().min(1).max(4096),
    network: z.object({ allowLocalhost: z.boolean(), allowPrivateIPs: z.boolean() }).strict(),
    /** `deep-link`: a restura://share link, public HTTPS only whatever `network` says. */
    source: z.enum(['deep-link', 'user']).optional(),
  })
  .strict();

interface NetworkPolicy {
  allowLocalhost: boolean;
  allowPrivateIPs: boolean;
}
type DownloadResult =
  | { ok: true; text: string; contentType?: string }
  | { ok: false; error: string };

interface Deps {
  makePinnedFetcher: (
    url: string,
    options: { allowLocalhost: boolean; allowPrivateIPs?: boolean }
  ) => Promise<Fetcher>;
}
const defaultDeps: Deps = { makePinnedFetcher };
let deps: Deps = defaultDeps;

/** Tests inject a fake pinned fetcher; `null` restores the real one. */
export function __setDeepLinkImportDepsForTests(next: Partial<Deps> | null): void {
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

const PUBLIC_ONLY: NetworkPolicy = { allowLocalhost: false, allowPrivateIPs: false };

/**
 * One guarded GET: the URL policy first, then each redirect hop resolved and
 * pinned separately (executeHttpProxy owns redirect policy while this adapter
 * closes DNS-rebinding windows). Cloud metadata stays blocked either way.
 */
async function guardedDownload(
  url: string,
  network: NetworkPolicy,
  options: { schemes: string[]; accept: string; followRedirects: boolean; failOnStatus: boolean }
): Promise<DownloadResult> {
  const policy = validateURL(url, { allowedSchemes: options.schemes, ...network });
  if (!policy.valid) return { ok: false, error: 'The import URL is not allowed.' };
  try {
    if (new URL(url).username || new URL(url).password)
      return { ok: false, error: 'Import URLs cannot contain credentials.' };
    const result = await executeHttpProxy(
      {
        method: 'GET',
        url,
        headers: { Accept: options.accept },
        ...(options.followRedirects ? {} : { redirectPolicy: { maxRedirects: 0 } }),
      },
      async (request) => (await deps.makePinnedFetcher(request.url, network))(request),
      network
    );
    if (!result.ok) return { ok: false, error: 'The import download failed security checks.' };
    const { status } = result.response;
    if (options.failOnStatus && (status < 200 || status >= 300)) {
      // Same wording as the Worker / CLI remote import, so `toShareError` maps it.
      return { ok: false, error: `Remote import failed with HTTP ${status}.` };
    }
    if (result.response.bodyEncoding)
      return { ok: false, error: 'The import source must be text.' };
    const contentType = result.response.headers['content-type'];
    return { ok: true, text: result.response.body, ...(contentType ? { contentType } : {}) };
  } catch {
    return { ok: false, error: 'The import download failed security checks.' };
  }
}

/** `<origin>/api/share/<id>` and nothing else: no query, fragment, extra segments. */
function isShareCiphertextUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const match = /^\/api\/share\/([^/]+)$/.exec(parsed.pathname);
    return Boolean(match?.[1] && SHARE_ID_PATTERN.test(match[1]) && !parsed.search && !parsed.hash);
  } catch {
    return false;
  }
}

/**
 * Confirmation-gated downloader for a reviewed deep-link import (public HTTPS
 * only), and the share-link ciphertext download (ADR 0047). A share link the
 * user pasted honours their desktop Security settings (Allow localhost / Allow
 * private IPs, sent by the renderer as S3 sync does), so a share on a
 * self-host instance on the LAN or on this machine can be opened, like the
 * CLI's --allow-localhost / --allow-private-ips. A `restura://share` deep link
 * (source `deep-link`) stays public HTTPS only, as the generic deep-link
 * import does. Share downloads are limited to the `/api/share/<id>` path,
 * `http:` only when localhost is allowed (as the CLI), and never follow
 * redirects.
 */
export function registerDeepLinkImportIPC(): void {
  ipcMain.handle(
    IPC.deepLink.fetchImport,
    createValidatedHandler(IPC.deepLink.fetchImport, ImportUrlSchema, ({ url }) =>
      guardedDownload(url, PUBLIC_ONLY, {
        schemes: ['https:'],
        accept: 'application/json, application/yaml, text/yaml, text/plain',
        followRedirects: true,
        failOnStatus: false,
      })
    )
  );
  ipcMain.handle(
    IPC.deepLink.fetchShare,
    createValidatedHandler(IPC.deepLink.fetchShare, ShareDownloadSchema, (input) => {
      const { url } = input;
      if (!isShareCiphertextUrl(url)) {
        return Promise.resolve({ ok: false as const, error: 'Not a share download URL.' });
      }
      const network = input.source === 'deep-link' ? PUBLIC_ONLY : input.network;
      return guardedDownload(url, network, {
        schemes: network.allowLocalhost ? ['https:', 'http:'] : ['https:'],
        accept: 'application/json',
        followRedirects: false,
        failOnStatus: true,
      });
    })
  );
}
