import { beforeEach, describe, expect, it } from 'vitest';
import { useMcpClientRequestStore } from '../useMcpClientRequestStore';
import { useMcpNotificationStore } from '../useMcpNotificationStore';
import type { McpConnection } from '../useMcpStore';
import {
  MAX_LOG_RESULT_CHARS,
  MAX_STDERR_CHARS,
  truncatedResultInfo,
  useMcpStore,
} from '../useMcpStore';

function connection(overrides: Partial<McpConnection> = {}): McpConnection {
  return {
    id: 'connection-1',
    url: 'https://mcp.example.com',
    transport: 'streamable-http',
    headers: [],
    status: 'error',
    capabilities: { tools: [{ name: 'search' }], resources: [], prompts: [] },
    log: [],
    lastError: 'connection failed',
    createdAt: 1,
    ...overrides,
  };
}

describe('useMcpStore.resetConnectionSession', () => {
  beforeEach(() => {
    useMcpStore.setState({
      connections: { 'connection-1': connection() },
      activeConnectionId: 'connection-1',
    });
  });

  it('clears only ephemeral session state while preserving connection configuration', () => {
    useMcpStore.getState().resetConnectionSession('connection-1');

    const reset = useMcpStore.getState().connections['connection-1'];
    expect(reset).toMatchObject({
      id: 'connection-1',
      url: 'https://mcp.example.com',
      transport: 'streamable-http',
      status: 'disconnected',
      capabilities: null,
      log: [],
      createdAt: 1,
    });
    expect(reset).not.toHaveProperty('lastError');
    expect(useMcpStore.getState().activeConnectionId).toBe('connection-1');
  });

  it('is a no-op when the connection no longer exists', () => {
    const before = useMcpStore.getState();

    useMcpStore.getState().resetConnectionSession('missing');

    expect(useMcpStore.getState().connections).toEqual(before.connections);
    expect(useMcpStore.getState().activeConnectionId).toBe(before.activeConnectionId);
  });

  it('keeps every connection action a no-op for an unknown id', () => {
    const before = useMcpStore.getState();
    const actions = before;
    actions.setUrl('missing', 'https://other.example.com');
    actions.setTransport('missing', 'http-sse');
    actions.setHeaders('missing', []);
    actions.setStatus('missing', 'connected');
    actions.setCapabilities('missing', null);
    actions.appendLog('missing', { method: 'tools/list', durationMs: 1 });
    actions.clearLog('missing');
    actions.removeConnection('missing');

    expect(useMcpStore.getState().connections).toEqual(before.connections);
    expect(useMcpStore.getState().activeConnectionId).toBe(before.activeConnectionId);
  });
});

describe('useMcpStore.createConnection', () => {
  beforeEach(() => {
    useMcpStore.setState({ connections: {}, activeConnectionId: null });
  });

  it('creates an active disconnected connection from a safe console draft without connecting', () => {
    const id = useMcpStore
      .getState()
      .createConnection('https://mcp.example.test', 'http-sse', [
        { id: 'header', key: 'Authorization', value: '[REDACTED]', enabled: true },
      ]);

    expect(useMcpStore.getState().activeConnectionId).toBe(id);
    expect(useMcpStore.getState().connections[id]).toMatchObject({
      url: 'https://mcp.example.test',
      transport: 'http-sse',
      status: 'disconnected',
      capabilities: null,
      headers: [{ key: 'Authorization', value: '[REDACTED]' }],
      log: [],
    });
  });
});

describe('useMcpStore stdio stderr buffer', () => {
  beforeEach(() => {
    useMcpStore.setState({ connections: {}, activeConnectionId: null });
  });

  it('appends, keeps only the newest MAX_STDERR_CHARS, clears, and is never persisted', () => {
    const id = useMcpStore.getState().createConnection('', 'stdio');
    useMcpStore.getState().appendStderr(id, '');
    expect(useMcpStore.getState().connections[id]).not.toHaveProperty('stderr');
    useMcpStore.getState().appendStderr(id, 'a'.repeat(MAX_STDERR_CHARS));
    useMcpStore.getState().appendStderr(id, 'tail');
    const stderr = useMcpStore.getState().connections[id]?.stderr ?? '';
    expect(stderr).toHaveLength(MAX_STDERR_CHARS);
    expect(stderr.endsWith('tail')).toBe(true);

    const persisted = useMcpStore.persist.getOptions().partialize?.(useMcpStore.getState()) as {
      connections: Record<string, object>;
    };
    expect(persisted.connections[id]).not.toHaveProperty('stderr');

    useMcpStore.getState().clearStderr(id);
    expect(useMcpStore.getState().connections[id]).not.toHaveProperty('stderr');
    const before = useMcpStore.getState().connections;
    useMcpStore.getState().clearStderr(id);
    useMcpStore.getState().appendStderr('missing', 'x');
    expect(useMcpStore.getState().connections).toBe(before);
  });
});

describe('useMcpStore connection removal and log bounds', () => {
  beforeEach(() => {
    useMcpStore.setState({ connections: {}, activeConnectionId: null });
    useMcpNotificationStore.setState({ entries: {}, subscriptions: {} });
    useMcpClientRequestStore.setState({ requests: [] });
  });

  it('removeConnection drops the notifications, subscriptions and parked prompts of that connection', () => {
    const id = useMcpStore.getState().createConnection('https://a');
    const keep = useMcpStore.getState().createConnection('https://b');
    const notifications = useMcpNotificationStore.getState();
    notifications.push(id, { kind: 'other', method: 'm', summary: 'm' });
    notifications.setSubscribed(id, 'file:///x', true);
    notifications.push(keep, { kind: 'other', method: 'm', summary: 'm' });
    useMcpClientRequestStore.getState().add({
      requestId: 'r1',
      connectionId: id,
      kind: 'sampling',
      params: {},
      receivedAt: 1,
    });

    useMcpStore.getState().removeConnection(id);
    // A late notification from the closing session must not resurrect the entry.
    useMcpNotificationStore.getState().push(id, { kind: 'other', method: 'late', summary: 'late' });
    useMcpNotificationStore.getState().setSubscribed(id, 'file:///y', true);

    const state = useMcpNotificationStore.getState();
    expect(state.entries).not.toHaveProperty(id);
    expect(state.subscriptions).not.toHaveProperty(id);
    expect(state.entries[keep]).toHaveLength(1);
    expect(useMcpClientRequestStore.getState().requests).toEqual([]);
  });

  it('keeps the newest result whole and clips large results once they move into history', () => {
    const id = useMcpStore.getState().createConnection('https://a');
    const big = {
      isError: false,
      content: [{ type: 'text', text: 'z'.repeat(MAX_LOG_RESULT_CHARS * 2) }],
      structuredContent: { ok: true },
    };
    useMcpStore.getState().appendLog(id, { method: 'tools/call', result: big, durationMs: 1 });
    expect(useMcpStore.getState().connections[id]!.log[0]!.result).toBe(big);

    useMcpStore.getState().appendLog(id, { method: 'tools/call', result: { a: 1 }, durationMs: 1 });
    const [newest, older] = useMcpStore.getState().connections[id]!.log;
    expect(newest!.result).toEqual({ a: 1 });
    const clipped = older!.result as Record<string, unknown>;
    expect(clipped.isError).toBe(false);
    expect(clipped.structuredContent).toEqual({ ok: true });
    expect(clipped).not.toHaveProperty('content');
    const info = truncatedResultInfo(clipped)!;
    expect(info.originalChars).toBe(JSON.stringify(big).length);
    expect(info.preview.length).toBeLessThanOrEqual(MAX_LOG_RESULT_CHARS);
    expect(JSON.stringify(clipped).length).toBeLessThan(MAX_LOG_RESULT_CHARS);
    // Small results pass through untouched.
    useMcpStore.getState().appendLog(id, { method: 'ping', durationMs: 1 });
    expect(useMcpStore.getState().connections[id]!.log[1]!.result).toEqual({ a: 1 });
  });
});
