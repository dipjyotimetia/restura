import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { HistoryItem, HttpRequest, KafkaRequest, WebSocketRequest } from '@/types';
import { openHistoryEntry } from '../openHistoryEntry';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => false,
}));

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

  it('re-opens a WebSocket session as an unlinked connection tab seeded from the entry (#904)', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    const request: WebSocketRequest = {
      id: 'w1',
      name: 'Feed',
      type: 'websocket',
      url: 'wss://feed.test/live',
      protocols: ['v1'],
      headers: [],
      message: { body: '{"op":"sub"}', format: 'json' },
      templates: [],
    };
    const tabId = openHistoryEntry({ id: 'h3', request, timestamp: 0 }) as string;
    const tab = useRequestStore.getState().tabs.find((t) => t.id === tabId);
    expect(tab?.modeOverride).toBe('websocket');
    expect(tab?.savedRequestId).toBeUndefined();
    expect(tab?.request.name).toBe('Feed');
    const ws = useWebSocketStore.getState();
    const conn = ws.connections[ws.connectionByTabId[tabId] ?? ''];
    expect(conn?.url).toBe('wss://feed.test/live');
    expect(conn?.protocols).toEqual(['v1']);
  });

  it('re-opens a Kafka session as an unlinked Kafka tab (#904)', async () => {
    useRequestStore.setState({ tabs: [], activeTabId: null });
    const request = { id: 'k1', name: 'Orders', type: 'kafka' } as unknown as KafkaRequest;
    const tabId = await openHistoryEntry({ id: 'h4', request, timestamp: 0 });
    const tab = useRequestStore.getState().tabs.find((t) => t.id === tabId);
    expect(tab?.modeOverride).toBe('kafka');
    expect(tab?.savedRequestId).toBeUndefined();
  });
});
