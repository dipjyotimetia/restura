/**
 * Small mount points the collection sidebar uses for share links, so the
 * sidebar itself only renders two components (ADR 0047 phase 3).
 */
import type { Collection } from '@shared/types';
import { Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { COLLECTION_SYNC_FLAG, useFlag } from '@/lib/shared/feature-flags';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SHARE_COLLECTION_EVENT } from '../lib/shareClient';
import { ShareLinkDialog } from './ShareLinkDialog';

/** Opt-in (settings) AND not vetoed by the `collections.sync` kill switch. */
export function useShareEnabled(): boolean {
  const optedIn = useSettingsStore((s) => s.settings.collectionSync?.enabled === true);
  const flag = useFlag(COLLECTION_SYNC_FLAG);
  return optedIn && flag;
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
  useEffect(() => {
    const open = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      setCollection(useCollectionStore.getState().getCollectionById(id) ?? null);
    };
    window.addEventListener(SHARE_COLLECTION_EVENT, open);
    return () => window.removeEventListener(SHARE_COLLECTION_EVENT, open);
  }, []);
  return <ShareLinkDialog collection={collection} onClose={() => setCollection(null)} />;
}
