/**
 * Renderer events that route share links (ADR 0047 phase 3). Kept apart from
 * `shareClient` so the entry chunk (sidebar, deep links, the home route) can
 * raise and listen for them without loading the share crypto and transport.
 */
import type { ShareImportRequest, ShareLinkParts, ShareLinkSource } from '@shared/share/url';

/** Routes a share link into the import review dialog. */
export const SHARE_LINK_IMPORT_EVENT = 'restura:share-link-import';
/** Opens the share dialog for a collection id. */
export const SHARE_COLLECTION_EVENT = 'restura:share-collection';

export function requestShareImport(parts: ShareLinkParts, source: ShareLinkSource): void {
  const detail: ShareImportRequest = { parts, source };
  window.dispatchEvent(new CustomEvent(SHARE_LINK_IMPORT_EVENT, { detail }));
}
