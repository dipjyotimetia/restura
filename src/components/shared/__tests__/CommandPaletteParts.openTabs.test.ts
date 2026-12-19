import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import type { HttpRequest, RequestTab } from '@/types';
import { openTabItems } from '../CommandPaletteParts';
import { tabChipProtocol } from '../lib/tabStrip';

const http = (over: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'R',
  type: 'http',
  method: 'GET',
  url: 'https://echo.restura.dev/anything',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...over,
});

const tab = (over: Partial<RequestTab> = {}): RequestTab =>
  ({ id: 't1', request: http(), isDirty: false, ...over }) as RequestTab;

describe('open tabs in the command palette', () => {
  beforeEach(() => {
    useWebSocketStore.setState({ connections: {}, connectionByTabId: {} });
    useSocketIOStore.setState({ connections: {}, connectionByTabId: {} });
  });

  it('shows a WebSocket tab with its socket URL, not the HTTP placeholder', () => {
    const ws = tab({ id: 'ws-tab', modeOverride: 'websocket' });
    useWebSocketStore.getState().ensureConnectionForTab('ws-tab', 'wss://echo.dev/ws');
    const [item] = openTabItems([ws], undefined, vi.fn());
    expect(item?.path).toBe('wss://echo.dev/ws');
    expect(item?.proto).toBe('websocket');
  });

  it('shows no URL for a WebSocket tab that has not been pointed anywhere yet', () => {
    const [item] = openTabItems(
      [tab({ id: 'ws-2', modeOverride: 'websocket' })],
      undefined,
      vi.fn()
    );
    expect(item?.path).toBeUndefined();
  });

  it('keeps the request URL for HTTP and SSE tabs', () => {
    const sse = tab({
      id: 'sse',
      request: {
        id: 's',
        name: 'S',
        type: 'sse',
        url: 'https://h/stream',
        headers: [],
        params: [],
        auth: { type: 'none' },
      },
    });
    const items = openTabItems([tab(), sse], undefined, vi.fn());
    expect(items.map((i) => i.path)).toEqual([
      'https://echo.restura.dev/anything',
      'https://h/stream',
    ]);
  });
});

describe('tabChipProtocol', () => {
  it('labels a saved GraphQL request (HTTP with a GraphQL body) as GraphQL', () => {
    const gql = tab({ request: http({ method: 'POST', body: { type: 'graphql', raw: '' } }) });
    expect(tabChipProtocol(gql)).toBe('graphql');
  });

  it('prefers the mode override, then the request type', () => {
    expect(tabChipProtocol(tab())).toBe('http');
    expect(tabChipProtocol(tab({ modeOverride: 'websocket' }))).toBe('websocket');
  });
});
