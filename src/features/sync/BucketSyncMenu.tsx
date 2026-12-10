import { CloudDownload, CloudUpload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useSyncStore } from '@/store/useSyncStore';
import { useCollectionSyncEnabled } from './useCollectionSyncEnabled';

/**
 * "Sync to bucket…" in a collection's menu. Hidden unless bucket sync is on in
 * settings AND allowed by the flag, and for folder/git-backed collections
 * (they sync through their own channel).
 */
export function BucketSyncMenuItem({
  collectionId,
  isFileCollection,
}: {
  collectionId: string;
  isFileCollection: boolean;
}) {
  const enabled = useCollectionSyncEnabled();
  const bound = useSyncStore((s) => Boolean(s.bindings[collectionId]));
  const openDialog = useSyncStore((s) => s.openDialog);
  if (!enabled || isFileCollection) return null;
  return (
    <DropdownMenuItem
      onClick={() => openDialog({ mode: 'collection', collectionId })}
      className="text-xs"
    >
      <CloudUpload className="mr-2 h-3.5 w-3.5" />
      {bound ? 'Bucket sync…' : 'Sync to bucket…'}
    </DropdownMenuItem>
  );
}

/** "Pull from bucket" next to New collection; same gating. */
export function PullFromBucketButton() {
  const enabled = useCollectionSyncEnabled();
  const openDialog = useSyncStore((s) => s.openDialog);
  if (!enabled) return null;
  return (
    <Button
      onClick={() => openDialog({ mode: 'pull' })}
      variant="ghost"
      size="icon"
      className="h-7 w-7 text-muted-foreground hover:text-foreground"
      aria-label="Pull a collection from a bucket"
      title="Pull a collection from a bucket"
    >
      <CloudDownload className="h-3.5 w-3.5" />
    </Button>
  );
}
