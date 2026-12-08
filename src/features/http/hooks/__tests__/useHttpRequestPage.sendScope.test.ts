import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as scriptPhasesModule from '@/features/http/lib/requestScriptPhases';
import type * as platformModule from '@/lib/shared/platform';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof platformModule>()),
  isElectron: () => false,
}));

vi.mock('@/components/shared/AriaLiveAnnouncer', () => ({
  useRequestAnnouncements: () => ({
    announceRequestSent: vi.fn(),
    announceRequestComplete: vi.fn(),
    announceRequestFailed: vi.fn(),
  }),
}));

vi.mock('axios', () => {
  const post = vi.fn().mockResolvedValue({
    data: { status: 200, statusText: 'OK', headers: {}, data: {} },
  });
  const mockAxios = Object.assign(vi.fn(), { post });
  return { default: mockAxios, isAxiosError: () => false };
});

// Stands in for a slow pre-request script: the user switches to a tab in
// another collection while it runs, before the executor resolves the URL.
const duringPreRequest = vi.hoisted(() => ({ current: () => {} }));
vi.mock('@/features/http/lib/requestScriptPhases', async (importOriginal) => {
  const actual = await importOriginal<typeof scriptPhasesModule>();
  return {
    ...actual,
    runPreRequestStep: async (...args: Parameters<typeof actual.runPreRequestStep>) => {
      duringPreRequest.current();
      return actual.runPreRequestStep(...args);
    },
  };
});

const request = (id: string, url: string) => ({
  id,
  name: id,
  type: 'http' as const,
  method: 'GET' as const,
  url,
  headers: [],
  params: [],
  body: { type: 'none' as const },
  auth: { type: 'none' as const },
});

describe('useHttpRequestPage — store-pass scope is pinned to the sending tab', () => {
  beforeEach(() => vi.resetModules());

  it("never resolves a token with another collection's environment after a mid-send tab switch", async () => {
    const { useEnvironmentStore } = await import('@/store/useEnvironmentStore');
    const { useRequestStore } = await import('@/store/useRequestStore');
    const { useCollectionStore } = await import('@/store/useCollectionStore');
    const axios = (await import('axios')).default as unknown as {
      post: ReturnType<typeof vi.fn>;
    };

    useCollectionStore.setState({
      collections: [
        { id: 'col-a', name: 'A', items: [{ id: 'item-a', name: 'a', type: 'request' }] },
        { id: 'col-b', name: 'B', items: [{ id: 'item-b', name: 'b', type: 'request' }] },
      ] as never,
    });
    // The active environment belongs to collection B; tab A's request cannot see it.
    useEnvironmentStore.setState({
      environments: [
        {
          id: 'env-b',
          name: 'B env',
          collectionId: 'col-b',
          variables: [{ id: 'v', key: 'bToken', value: 'b-only-value', enabled: true }],
        },
      ],
      activeEnvironmentId: 'env-b',
    });
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab-a',
          isDirty: false,
          savedRequestId: 'item-a',
          request: request('item-a', 'https://a.example/x?t={{bToken}}'),
        },
        {
          id: 'tab-b',
          isDirty: false,
          savedRequestId: 'item-b',
          request: request('item-b', 'https://b.example/'),
        },
      ],
      activeTabId: 'tab-a',
      isLoading: false,
    });
    duringPreRequest.current = () => useRequestStore.setState({ activeTabId: 'tab-b' });

    // Unpinned, the store pass would now read tab B's collection and answer `bToken`.
    expect(useEnvironmentStore.getState().resolveVariables('{{bToken}}')).toBe('{{bToken}}');

    const { useHttpRequestPage } = await import('../useHttpRequestPage');
    const { result } = renderHook(() => useHttpRequestPage());
    await act(async () => {
      await result.current.handlers.sendRequest();
    });

    expect(useRequestStore.getState().activeTabId).toBe('tab-b');
    const sent = JSON.stringify(axios.post.mock.calls);
    expect(sent).toContain('a.example');
    expect(sent).not.toContain('b-only-value');
  });
});
