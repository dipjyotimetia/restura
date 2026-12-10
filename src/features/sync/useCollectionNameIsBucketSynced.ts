import { useCollectionStore } from '@/store/useCollectionStore';
import { useSyncStore } from '@/store/useSyncStore';

/**
 * Whether the collection an import would replace (the first one with this
 * name, as the import's replace path picks it) is bound to a bucket.
 */
export function useCollectionNameIsBucketSynced(name: string | undefined): boolean {
  const bindings = useSyncStore((s) => s.bindings);
  const id = useCollectionStore((s) =>
    name === undefined ? undefined : s.collections.find((c) => c.name === name)?.id
  );
  return id !== undefined && bindings[id] !== undefined;
}
