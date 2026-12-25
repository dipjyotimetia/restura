import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { refreshTabsAtLaunch } from '@/store/lib/refreshTabsAtLaunch';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { McpRequest } from '@/types';
import { useMcpStore } from '../../store/useMcpStore';
import { useMcpTabConnection } from '../useMcpTabConnection';

const URL = 'https://mcp.example.com';
const ROOTS = [{ uri: 'file:///work', name: 'work' }];
const request = (id: string, extra = {}) =>
  ({
    id,
    name: id,
    type: 'mcp',
    url: URL,
    transport: 'streamable-http',
    headers: [{ id: 'h', key: 'X-Team', value: 'qa', enabled: true }],
    auth: { type: 'none' },
    ...extra,
  }) as unknown as McpRequest;
const open = (...requests: Array<{ id: string }>) =>
  useRequestStore.setState({
    tabs: requests.map((r) => ({ id: `tab-${r.id}`, request: r, isDirty: false })) as never,
    activeTabId: `tab-${requests[0]?.id}`,
  });
const requestOf = (tabId: string) =>
  useRequestStore.getState().tabs.find((tab) => tab.id === tabId)?.request as McpRequest;
const keepRootsOnConnection = (savedFor = URL) => {
  const id = useMcpStore.getState().createConnection(savedFor);
  const record = useMcpStore.getState().connections[id];
  if (!record) throw new Error('no connection');
  useMcpStore.setState({ connections: { [id]: { ...record, roots: ROOTS } } });
  return id;
};
const render = () => renderHook(() => useMcpTabConnection()).result;

beforeEach(() =>
  useMcpStore.setState({ connections: {}, connectionByTabId: {}, activeConnectionId: null })
);

describe('useMcpTabConnection', () => {
  it('gives each tab its own record that follows the endpoint of its request', () => {
    open(request('a'), request('b', { url: 'https://other.example.com' }));
    const result = render();
    const first = result.current.active;
    expect(first).toMatchObject({ url: URL, transport: 'streamable-http' });
    expect(first?.headers).toEqual(requestOf('tab-a').headers);

    act(() =>
      useRequestStore
        .getState()
        .updateRequestForTab('tab-a', { url: `${URL}/v2`, transport: 'http-sse' })
    );
    expect(result.current.active).toMatchObject({
      id: first?.id,
      url: `${URL}/v2`,
      transport: 'http-sse',
    });

    act(() => useRequestStore.setState({ activeTabId: 'tab-b' }));
    expect(result.current.active?.url).toBe('https://other.example.com');
    expect(result.current.active?.id).not.toBe(first?.id);
  });

  it('makes no record for a tab of another protocol, or without a tab', () => {
    open({ id: 'h', type: 'http' } as never);
    const result = render();
    expect(result.current).toMatchObject({ request: null, active: null });
    act(() => useRequestStore.setState({ tabs: [], activeTabId: null }));
    expect(result.current.active).toBeNull();
    expect(useMcpStore.getState().connections).toEqual({});
  });

  it.each([
    ['the server they were set for', URL, ROOTS],
    ['no other server', 'https://elsewhere.example.com', undefined],
  ])('moves folders kept by an older version to %s', (_name, savedFor, roots) => {
    const id = keepRootsOnConnection(savedFor);
    open(request('a'));
    const result = render();
    expect(result.current.active?.id).toBe(id);
    expect(result.current.active).not.toHaveProperty('roots');
    expect(requestOf('tab-a').roots).toEqual(roots);
    expect(useRequestStore.getState().tabs[0]?.isDirty).toBe(false);
  });

  it('keeps moved folders in the tab of a saved request over the next launch', () => {
    keepRootsOnConnection();
    const saved = request('a');
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'API',
          items: [{ id: 'a', name: 'a', type: 'request', request: saved }],
        },
      ],
    });
    open(saved);
    useRequestStore.setState(({ tabs }) => ({
      tabs: tabs.map((tab) => ({ ...tab, savedRequestId: 'a' })),
    }));
    render();
    act(() => void refreshTabsAtLaunch());
    expect(requestOf('tab-a').roots).toEqual(ROOTS);
    // The folders are not in the saved request yet, and the tab says so.
    expect(useRequestStore.getState().tabs[0]?.isDirty).toBe(true);
  });
});
