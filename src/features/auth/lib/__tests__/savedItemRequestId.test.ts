import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection, RequestTab } from '@/types';
import { authScopeRequestId, itemIdOfRequest, savedItemRequestId } from '../savedItemRequestId';

const request = (id: string, requestId: string) => ({
  id,
  name: id,
  type: 'request',
  request: { id: requestId },
});
const collections = [
  { id: 'c0', name: 'No items' },
  { id: 'c1', name: 'Empty', items: [{ id: 'f0', name: 'F', type: 'folder' }] },
  {
    id: 'c2',
    name: 'Shop',
    items: [
      request('top', 'r-top'),
      { id: 'f1', name: 'F', type: 'folder', items: [request('deep', 'r-deep')] },
    ],
  },
] as unknown as Collection[];

describe('saved item and request ids', () => {
  it.each([
    ['top', 'r-top'],
    ['deep', 'r-deep'],
  ])('maps item %s to request %s and back, folders included', (item, requestId) => {
    expect(savedItemRequestId(item, collections)).toBe(requestId);
    expect(itemIdOfRequest(requestId, collections)).toBe(item);
  });

  it('finds nothing for an unknown id, a folder or no id', () => {
    expect(savedItemRequestId('gone', collections)).toBeUndefined();
    expect(savedItemRequestId('f1', collections)).toBeUndefined();
    expect(savedItemRequestId(undefined, collections)).toBeUndefined();
    expect(itemIdOfRequest('gone', collections)).toBeUndefined();
  });
});

describe('authScopeRequestId', () => {
  beforeEach(() => useCollectionStore.setState({ collections }));
  const tab = (id: string, extra: Partial<RequestTab>) =>
    ({ id, request: { id: 'copy' }, ...extra }) as RequestTab;

  it.each<[string, RequestTab[], string]>([
    ['the item a duplicate came from', [tab('t', { originItemId: 'deep' })], 'r-deep'],
    ['itself once that item is gone', [tab('t', { originItemId: 'gone' })], 'copy'],
    [
      'itself when it is saved',
      [tab('t', { originItemId: 'deep', savedRequestId: 'top' })],
      'copy',
    ],
    ['itself without an open tab', [], 'copy'],
    [
      'the active tab, not another one holding the same request',
      [tab('other', { originItemId: 'top' }), tab('t', { originItemId: 'deep' })],
      'r-deep',
    ],
  ])('takes the auth of %s', (_name, tabs, expected) => {
    expect(authScopeRequestId('copy', { tabs, activeTabId: 't' })).toBe(expected);
  });
});
