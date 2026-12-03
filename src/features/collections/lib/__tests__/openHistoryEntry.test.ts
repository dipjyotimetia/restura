import { afterEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import type { HistoryItem, HttpRequest } from '@/types';
import { openHistoryEntry } from '../openHistoryEntry';

const make = (id: string, url: string): HistoryItem => {
  const request: HttpRequest = {
    id: 'r1',
    name: 'R',
    type: 'http',
    method: 'GET',
    url,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
  return { id, request, timestamp: 0 };
};

describe('openHistoryEntry (C-2)', () => {
  afterEach(() => useRequestStore.setState({ tabs: [], activeTabId: null }));

  it('opens an unlinked tab per entry, even when the same request is already open', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    const a = openHistoryEntry(make('h1', 'https://a.test'));
    const b = openHistoryEntry(make('h2', 'https://b.test'));
    const { tabs } = useRequestStore.getState();
    expect(a).not.toBe(b);
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab.savedRequestId).toBeUndefined();
    expect(tabs.map((t) => (t.request as HttpRequest).url)).toEqual([
      'https://a.test',
      'https://b.test',
    ]);
  });
});
