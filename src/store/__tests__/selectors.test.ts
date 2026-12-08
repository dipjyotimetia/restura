import { beforeEach, describe, expect, it } from 'vitest';
import type { HistoryItem } from '@/types';
import { selectFavoriteIds, selectHistoryCount } from '../selectors';

// Mock data
const mockHistoryItems: HistoryItem[] = [
  {
    id: 'history-1',
    request: {
      id: 'req-1',
      type: 'http',
      name: 'Test Request 1',
      method: 'GET',
      url: 'https://api.example.com/users',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
    response: {
      id: 'res-1',
      requestId: 'req-1',
      status: 200,
      statusText: 'OK',
      headers: {},
      body: '{}',
      time: 100,
      size: 2,
      timestamp: Date.now() - 1000,
    },
    timestamp: Date.now() - 1000,
  },
  {
    id: 'history-2',
    request: {
      id: 'req-2',
      type: 'http',
      name: 'Test Request 2',
      method: 'POST',
      url: 'https://api.example.com/users',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
    response: {
      id: 'res-2',
      requestId: 'req-2',
      status: 201,
      statusText: 'Created',
      headers: {},
      body: '{}',
      time: 150,
      size: 2,
      timestamp: Date.now() - 2000,
    },
    timestamp: Date.now() - 2000,
  },
  {
    id: 'history-3',
    request: {
      id: 'req-3',
      type: 'http',
      name: 'Test Request 3',
      method: 'DELETE',
      url: 'https://api.example.com/users/1',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    },
    timestamp: Date.now() - 3000,
  },
];

describe('History Selectors', () => {
  const historyState = {
    history: mockHistoryItems,
    favorites: ['history-1', 'history-3'],
  };

  describe('selectHistoryCount', () => {
    it('should return total history count', () => {
      expect(selectHistoryCount(historyState)).toBe(3);
    });

    it('should return 0 for empty history', () => {
      expect(selectHistoryCount({ history: [], favorites: [] })).toBe(0);
    });
  });

  describe('selectFavoriteIds', () => {
    it('should return favorite IDs', () => {
      const favorites = selectFavoriteIds(historyState);
      expect(favorites).toEqual(['history-1', 'history-3']);
    });

    it('returns the store array itself (stable ref, safe without useShallow)', () => {
      expect(selectFavoriteIds(historyState)).toBe(historyState.favorites);
    });
  });
});

// React hook selectors — test via renderHook
import { act, renderHook } from '@testing-library/react';
import {
  useActiveRequest,
  useActiveResponse,
  useActiveStreamingEvents,
  useActiveTab,
  useActiveTabField,
} from '../selectors';
import { useRequestStore } from '../useRequestStore';

describe('useActiveTab / useActiveRequest / useActiveResponse hooks', () => {
  beforeEach(() => {
    useRequestStore.setState({
      tabs: [],
      activeTabId: null,
      isLoading: false,
    });
  });

  it('useActiveTab returns null when no tabs', () => {
    const { result } = renderHook(() => useActiveTab());
    expect(result.current).toBeNull();
  });

  it('useActiveRequest returns null when no tabs', () => {
    const { result } = renderHook(() => useActiveRequest('http'));
    expect(result.current).toBeNull();
  });

  it('useActiveResponse returns null when no tabs', () => {
    const { result } = renderHook(() => useActiveResponse());
    expect(result.current).toBeNull();
  });

  it('useActiveStreamingEvents returns null when no tabs', () => {
    const { result } = renderHook(() => useActiveStreamingEvents());
    expect(result.current).toBeNull();
  });

  it('useActiveTabField passes null when there is no active tab', () => {
    const { result } = renderHook(() => useActiveTabField((tab) => tab?.id ?? 'none'));
    expect(result.current).toBe('none');
  });

  it('useActiveTabField does not re-render when an unrelated tab field changes', () => {
    const request = {
      id: 'req-1',
      type: 'http' as const,
      name: 'R',
      method: 'GET' as const,
      url: 'https://a.example',
      headers: [],
      params: [],
      body: { type: 'none' as const },
      auth: { type: 'none' as const },
    };
    useRequestStore.setState({
      tabs: [{ id: 'tab-1', request } as never],
      activeTabId: 'tab-1',
    });
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useActiveTabField((tab) => tab?.request.name ?? null);
    });
    expect(result.current).toBe('R');
    const before = renders;
    act(() => {
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) => ({ ...t, request: { ...t.request, url: 'https://b.example' } })),
      }));
    });
    expect(renders).toBe(before);
    act(() => {
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map((t) => ({ ...t, request: { ...t.request, name: 'R2' } })),
      }));
    });
    expect(result.current).toBe('R2');
  });
});
