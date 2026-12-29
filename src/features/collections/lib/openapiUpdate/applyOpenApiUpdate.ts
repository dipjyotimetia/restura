import { toast } from 'sonner';
import { refreshSavedTabs } from '@/store/lib/refreshSavedTabs';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection } from '@/types';
import { readOpenApiImport } from './importedRequest';
import { updateFromOpenApi } from './openapiUpdate';

/** Long enough to open a request or two and look. */
const UNDO_MS = 60_000;

/** The collections that an import of `imported` can update: imported from that spec, or named like it. */
export function updatableCollections(
  collections: readonly Collection[],
  imported: Collection
): Collection[] {
  const title = readOpenApiImport(imported)?.title;
  if (title === undefined) return [];
  return collections.filter(
    (collection) =>
      collection.name === imported.name || readOpenApiImport(collection)?.title === title
  );
}

/** Writes every root field an update can change, an absent one included. */
function write(id: string, { items, variables, description, openapiImport }: Collection): void {
  const updates = { items, variables, description, openapiImport } as Partial<Collection>;
  useCollectionStore.getState().updateCollection(id, updates);
}

function undo(before: Collection, after: Collection): void {
  const current = useCollectionStore.getState().getCollectionById(before.id);
  if (current !== after) {
    toast.error(
      current
        ? `"${current.name}" was edited after the update, so it was not undone`
        : `"${before.name}" is not there any more`
    );
    return;
  }
  write(before.id, before);
  const restored = useCollectionStore.getState().getCollectionById(before.id);
  if (restored) refreshSavedTabs(after, restored);
}

/**
 * Update a collection from a newly imported spec. Open tabs come along: an
 * unedited one shows the new version, an edited one keeps its edits.
 */
export function applyOpenApiUpdate(collectionId: string, imported: Collection): void {
  const store = useCollectionStore.getState();
  const before = store.getCollectionById(collectionId);
  if (!before) throw new Error('The collection to update is not there any more');
  write(collectionId, updateFromOpenApi(before, imported).collection);
  store.setActiveCollection(collectionId);
  const after = useCollectionStore.getState().getCollectionById(collectionId);
  if (!after) return;
  refreshSavedTabs(before, after);
  toast.success(`Updated "${after.name}"`, {
    duration: UNDO_MS,
    action: { label: 'Undo', onClick: () => undo(before, after) },
  });
}
