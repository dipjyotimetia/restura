import type { CollectionItem } from '@shared/types';
import { Button } from '@/components/ui/button';
import { openCollectionItem } from '@/features/collections/lib/openCollectionItem';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';
import { dismissBlankedSecretsNotice } from './dismissBlankedNotice';

function findItem(items: CollectionItem[], id: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const children = (item as CollectionItem & { items?: CollectionItem[] }).items;
    const found = children ? findItem(children, id) : undefined;
    if (found) return found;
  }
  return undefined;
}

/**
 * Persistent, non-blocking notice after "take remote" left secret fields
 * blank: each affected request and field, with a link that opens the request
 * so the user can re-enter them. Persisted in the sync Dexie database, so it
 * stays across reloads until dismissed.
 */
export function BlankedSecretsNotice() {
  const blanked = useSyncStore((s) => s.blankedSecrets);
  const collections = useCollectionStore((s) => s.collections);
  const entries = Object.entries(blanked).filter(([, list]) => list.length > 0);
  if (entries.length === 0) return null;
  return (
    <div className="grid gap-2">
      {entries.map(([collectionId, list]) => {
        const collection = collections.find((c) => c.id === collectionId);
        return (
          <div
            key={collectionId}
            role="status"
            className="grid gap-1 rounded border border-warning/40 bg-warning/10 p-2 text-xs"
          >
            <div className="font-medium">
              Re-enter secrets in {collection?.name ?? 'a synced collection'}
            </div>
            <ul className="grid gap-0.5">
              {list.map((entry) => {
                const item =
                  entry.kind === 'item' && collection
                    ? findItem(collection.items, entry.itemId)
                    : undefined;
                return (
                  <li key={`${entry.kind}:${entry.itemId}`}>
                    {item ? (
                      <button
                        type="button"
                        className="underline"
                        aria-label={`Open ${entry.label}`}
                        onClick={() => openCollectionItem(item)}
                      >
                        {entry.label}
                      </button>
                    ) : (
                      <span>{entry.label}</span>
                    )}
                    : {entry.fields.join(', ') || 'secret fields'}
                  </li>
                );
              })}
            </ul>
            <div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  void dismissBlankedSecretsNotice(collectionId).catch(() => undefined)
                }
              >
                Dismiss
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
