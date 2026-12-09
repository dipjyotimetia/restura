import { parseShareUrl, type ShareLinkParts } from '@shared/share';
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SHARE_LINK_IMPORT_EVENT } from '../lib/shareClient';

// Survives the `/s/:id` → `/` navigation even if the route change remounts Home.
let pendingFromLocation: ShareLinkParts | undefined;

/**
 * Routes an incoming share link into the import review dialog (never imports
 * by itself). Two sources:
 *
 * - the web URL `https://<host>/#/s/<id>?k=<key>` (hash router path `/s/:id`):
 *   parsed from `window.location`, then the address bar is reset to `#/` so
 *   the key does not linger in the URL or the back/forward history entry;
 * - the `restura:share-link-import` event (desktop `restura://share` deep
 *   links, via DeepLinkCoordinator).
 */
export function useShareLinkImport(openImportDialog: () => void): {
  shareSource: ShareLinkParts | undefined;
  clearShareSource: () => void;
} {
  const [shareSource, setShareSource] = useState<ShareLinkParts | undefined>();
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (location.pathname.startsWith('/s/')) {
      pendingFromLocation = parseShareUrl(window.location.href) ?? undefined;
      navigate('/', { replace: true });
      return;
    }
    if (pendingFromLocation) {
      setShareSource(pendingFromLocation);
      pendingFromLocation = undefined;
      openImportDialog();
    }
  }, [location.pathname, navigate, openImportDialog]);

  useEffect(() => {
    const onShare = (event: Event) => {
      setShareSource((event as CustomEvent<ShareLinkParts>).detail);
      openImportDialog();
    };
    window.addEventListener(SHARE_LINK_IMPORT_EVENT, onShare);
    return () => window.removeEventListener(SHARE_LINK_IMPORT_EVENT, onShare);
  }, [openImportDialog]);

  const clearShareSource = useCallback(() => setShareSource(undefined), []);
  return { shareSource, clearShareSource };
}
