import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { useWorkflowStore } from '@/store/useWorkflowStore';
import type { Collection } from '@/types';
import { useSidebarWorkflows } from '../useSidebarWorkflows';

const collections: Collection[] = [
  { id: 'c1', name: 'Shop', items: [{ id: 'r', name: 'checkout', type: 'request' }] },
  { id: 'c2', name: 'Bank', items: [] },
];

describe('useSidebarWorkflows', () => {
  beforeEach(() => {
    const store = useWorkflowStore.getState();
    useWorkflowStore.setState({ workflows: [store.createNewWorkflow('Nightly sync', 'c2')] });
    useArazzoWorkflowStore.setState({
      documents: [
        {
          id: 'a1',
          collectionId: 'c1',
          fileName: 'pay.yaml',
          document: { info: { title: 'Pay' } },
        },
        { id: 'a2', collectionId: 'c1', fileName: 'refund.yaml', document: {} },
      ] as never,
    });
  });

  const idsFor = (query: string) =>
    renderHook(() =>
      useSidebarWorkflows(collections, query)
    ).result.current.workflowCollections.map((c) => c.id);

  it('counts workflows and Arazzo files per collection', () => {
    const { result } = renderHook(() => useSidebarWorkflows(collections, ''));
    expect(result.current.workflowCounts).toEqual({ c1: 2, c2: 1 });
    expect(result.current.workflowCollections).toBe(collections);
  });

  it('finds a collection by a workflow name, not by its requests', () => {
    expect(idsFor('NIGHTLY')).toEqual(['c2']);
    expect(idsFor('refund')).toEqual(['c1']);
    expect(idsFor('shop')).toEqual(['c1']);
    expect(idsFor('checkout')).toEqual([]);
  });
});
