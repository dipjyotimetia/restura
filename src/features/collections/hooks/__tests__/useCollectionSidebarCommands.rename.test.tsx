import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Collection, HttpRequest } from '@/types';
import { useCollectionSidebarCommands } from '../useCollectionSidebarCommands';

const request: HttpRequest = {
  id: 'r1',
  name: 'Old',
  type: 'http',
  method: 'GET',
  url: 'https://example.com',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

describe('sidebar item rename (C-1)', () => {
  afterEach(() => {
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({ tabs: [], activeTabId: null });
  });

  it('renames item.request.name and the open bound tab without marking it dirty', () => {
    const collection: Collection = {
      id: 'c1',
      name: 'Col',
      items: [{ id: 'i1', name: 'Old', type: 'request', request }],
    } as Collection;
    useCollectionStore.setState({ collections: [collection] });
    const tabId = useRequestStore.getState().openTab(request, { savedRequestId: 'i1' });

    const { result } = renderHook(() => useCollectionSidebarCommands());
    act(() => result.current.startItemRename('i1', 'Old'));
    act(() => result.current.setItemRenameValue('New'));
    act(() => result.current.commitItemRename('c1', 'i1'));

    const item = useCollectionStore.getState().collections[0]?.items[0];
    expect(item?.name).toBe('New');
    expect(item?.request?.name).toBe('New');
    const tab = useRequestStore.getState().tabs.find((t) => t.id === tabId);
    expect(tab?.request.name).toBe('New');
    expect(tab?.isDirty).toBeFalsy();
  });
});
