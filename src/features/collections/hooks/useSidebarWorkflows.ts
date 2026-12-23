import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection } from '@/types';

/**
 * What the Workflows tab lists: the workflows each collection holds (Arazzo files
 * included), and the collections the search box keeps, which are those whose own
 * name or one of whose workflows' names matches.
 */
export function useSidebarWorkflows(collections: Collection[], searchQuery: string) {
  // `collectionId` then name, flattened so shallow equality skips unrelated store writes.
  const owsPairs = useWorkflowStore(
    useShallow((s) => s.workflows.flatMap((w) => [w.collectionId, w.document.document.name]))
  );
  const arazzoPairs = useArazzoWorkflowStore(
    useShallow((s) =>
      s.documents.flatMap((d) => [d.collectionId, d.document.info?.title ?? d.fileName])
    )
  );
  return useMemo(() => {
    const names = new Map<string, string[]>();
    for (const pairs of [owsPairs, arazzoPairs]) {
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const id = pairs[i] as string;
        names.set(id, [...(names.get(id) ?? []), pairs[i + 1] as string]);
      }
    }
    const q = searchQuery.trim().toLowerCase();
    return {
      workflowCounts: Object.fromEntries([...names].map(([id, list]) => [id, list.length])),
      workflowCollections: q
        ? collections.filter((c) =>
            [c.name, ...(names.get(c.id) ?? [])].some((name) => name.toLowerCase().includes(q))
          )
        : collections,
    };
  }, [owsPairs, arazzoPairs, collections, searchQuery]);
}
