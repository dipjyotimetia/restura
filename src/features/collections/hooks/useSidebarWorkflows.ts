import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { useWorkflowStore, workflowTitle } from '@/store/useWorkflowStore';
import type { Collection } from '@/types';

/**
 * The collections the Workflows tab lists: those the search box keeps, whose own
 * name or one of whose workflows' names (Arazzo files included) matches.
 */
export function useSidebarWorkflows(collections: Collection[], searchQuery: string): Collection[] {
  // `collectionId` then name, flattened so shallow equality skips unrelated store writes.
  const owsPairs = useWorkflowStore(
    useShallow((s) => s.workflows.flatMap((w) => [w.collectionId, workflowTitle(w)]))
  );
  const arazzoPairs = useArazzoWorkflowStore(
    useShallow((s) =>
      s.documents.flatMap((d) => [d.collectionId, d.document.info?.title ?? d.fileName])
    )
  );
  return useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return collections;
    const names = new Map<string, string[]>();
    for (const pairs of [owsPairs, arazzoPairs]) {
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const id = pairs[i] as string;
        names.set(id, [...(names.get(id) ?? []), pairs[i + 1] as string]);
      }
    }
    return collections.filter((c) =>
      [c.name, ...(names.get(c.id) ?? [])].some((name) => name.toLowerCase().includes(q))
    );
  }, [owsPairs, arazzoPairs, collections, searchQuery]);
}
