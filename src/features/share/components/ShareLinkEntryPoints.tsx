/**
 * Small mount points the collection sidebar uses for share links, so the
 * sidebar itself only renders two components (ADR 0047 phase 3).
 */
import type { Collection } from '@shared/types';
import { Share2 } from 'lucide-react';
import { type ComponentProps, useEffect, useState } from 'react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { LazyDialogFallback, lazyComponent } from '@/lib/shared/lazyComponent';
import { useCollectionSyncAllowed } from '@/store/lib/collectionSyncAllowed';
import { useCollectionStore } from '@/store/useCollectionStore';
// Eager on purpose: importing the store registers the `shareLinks` persisted
// version, which backup restore needs before the lazy dialog has ever opened.
import '@/store/useShareLinksStore';
import { SHARE_COLLECTION_EVENT } from '../lib/shareEvents';
import type { ShareLinkDialog as ShareLinkDialogComponent } from './ShareLinkDialog';

// The dialog pulls in the share crypto and transport: loaded on first open.
const ShareLinkDialog = lazyComponent<ComponentProps<typeof ShareLinkDialogComponent>>(
  () => import('./ShareLinkDialog').then((m) => ({ default: m.ShareLinkDialog })),
  <LazyDialogFallback />
);

/** Opt-in (settings) AND not vetoed by the `collections.sync` kill switch. */
export function useShareEnabled(): boolean {
  return useCollectionSyncAllowed();
}

/** "Share link…" in a collection's menu; renders nothing unless sharing is enabled. */
export function ShareCollectionMenuItem({ collectionId }: { collectionId: string }) {
  const enabled = useShareEnabled();
  if (!enabled) return null;
  return (
    <DropdownMenuItem
      onClick={() =>
        window.dispatchEvent(new CustomEvent(SHARE_COLLECTION_EVENT, { detail: collectionId }))
      }
      className="text-xs"
    >
      <Share2 className="mr-2 h-3.5 w-3.5" />
      Share link…
    </DropdownMenuItem>
  );
}

/** Mount once (the sidebar): hosts the share dialog for whichever collection asked. */
export function ShareLinkDialogHost() {
  const [collection, setCollection] = useState<Collection | null>(null);
  // Mounted from the first request on, so later closes keep their animation.
  const [requested, setRequested] = useState(false);
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      setRequested(true);
      setCollection(useCollectionStore.getState().getCollectionById(id) ?? null);
    };
    window.addEventListener(SHARE_COLLECTION_EVENT, open);
    return () => window.removeEventListener(SHARE_COLLECTION_EVENT, open);
  }, []);
  if (!requested) return null;
  return <ShareLinkDialog collection={collection} onClose={() => setCollection(null)} />;
}
