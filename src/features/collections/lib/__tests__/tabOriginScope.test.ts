import { beforeEach, describe, expect, it } from 'vitest';
import {
  postmanSendBlockedReason,
  resolveInheritedAuthFor,
} from '@/features/auth/lib/resolveInheritedAuthFor';
import { buildActiveRequestVariableResolution } from '@/lib/shared/activeRequestScopes';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { Collection, CollectionItem, HistoryItem, HttpRequest } from '@/types';
import { openCollectionItem } from '../openCollectionItem';
import { openHistoryEntry } from '../openHistoryEntry';

const request: HttpRequest = {
  id: 'r1',
  name: 'List users',
  type: 'http',
  method: 'GET',
  url: '{{base}}/users',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};
const item: CollectionItem = { id: 'i1', name: 'List users', type: 'request', request };
const collection: Collection = {
  id: 'c1',
  name: 'Shop',
  auth: { type: 'bearer', bearer: { token: 'tok' } },
  variables: [{ id: 'v', key: 'base', value: 'https://api.test', enabled: true }],
  items: [
    {
      id: 'f1',
      name: 'Users',
      type: 'folder',
      variables: [{ id: 'w', key: 'team', value: 'blue', enabled: true }],
      items: [item],
    },
  ],
};

const activeTab = () => useRequestStore.getState().getActiveTab()!;
const expectScope = () => {
  const { values, collectionId } = buildActiveRequestVariableResolution();
  expect(values).toMatchObject({ base: 'https://api.test', team: 'blue' });
  expect(collectionId).toBe('c1');
  expect(resolveInheritedAuthFor(activeTab().request)?.sourceName).toBe('Shop');
  expect(activeTab().savedRequestId).toBeUndefined();
};

describe('a tab that came from a saved request keeps its variables and inherited auth', () => {
  beforeEach(() => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    useHistoryStore.setState({ history: [] });
    useCollectionStore.setState({ collections: [structuredClone(collection)] });
  });

  it('when reopened from History', () => {
    openCollectionItem(item);
    useHistoryStore.getState().addHistoryItem(activeTab().request);
    const entry = useHistoryStore.getState().history[0] as HistoryItem;
    expect(entry.originItemId).toBe('i1');
    openHistoryEntry(entry);
    expectScope();
  });

  it('when reopened from an entry written before origins were stored', () => {
    openHistoryEntry({ id: 'h', request, timestamp: 0 });
    expectScope();
  });

  it('when duplicated, and in a duplicate of the duplicate and its history entry', () => {
    openCollectionItem(item);
    useRequestStore.getState().duplicateTab(activeTab().id);
    expectScope();
    useRequestStore.getState().duplicateTab(activeTab().id);
    expectScope();
    useHistoryStore.getState().addHistoryItem(activeTab().request);
    openHistoryEntry(useHistoryStore.getState().history[0] as HistoryItem);
    expectScope();
  });

  it.each([
    [{ noauth: true }, false],
    [{ auth: { type: 'hawk' } }, true],
  ])(
    'never sends a copy of a request marked %o with the auth of its folder',
    (_postman, refused) => {
      const guarded = structuredClone(collection);
      Object.assign(guarded.items[0]!.items![0]!, { _postman });
      useCollectionStore.setState({ collections: [guarded] });
      openCollectionItem(item);
      useRequestStore.getState().duplicateTab(activeTab().id);
      expect(resolveInheritedAuthFor(activeTab().request)).toBeUndefined();
      expect(postmanSendBlockedReason(activeTab().request) !== undefined).toBe(refused);
    }
  );

  it('falls back to no collection scope once the original is deleted', () => {
    openCollectionItem(item);
    useRequestStore.getState().duplicateTab(activeTab().id);
    useCollectionStore.setState({ collections: [] });
    expect(buildActiveRequestVariableResolution()).toMatchObject({ collectionId: null });
    expect(resolveInheritedAuthFor(activeTab().request)).toBeUndefined();
  });
});
