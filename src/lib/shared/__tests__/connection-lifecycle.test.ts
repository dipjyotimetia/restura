import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupConnectionLifecycle, tabStoreConnectionLifecycle } from '../connection-lifecycle';

describe('cleanupConnectionLifecycle', () => {
  it('disconnects the runtime before removing the persisted connection', () => {
    const calls: string[] = [];

    cleanupConnectionLifecycle('tab-1', {
      connectionIdForTab: () => 'connection-1',
      disconnect: (connectionId) => {
        calls.push(`disconnect:${connectionId}`);
      },
      removeConnectionForTab: (tabId) => {
        calls.push(`remove:${tabId}`);
      },
    });

    expect(calls).toEqual(['disconnect:connection-1', 'remove:tab-1']);
  });

  it('does nothing when the tab has no connection', () => {
    const disconnect = vi.fn();
    const removeConnectionForTab = vi.fn();

    cleanupConnectionLifecycle('missing', {
      connectionIdForTab: () => undefined,
      disconnect,
      removeConnectionForTab,
    });

    expect(disconnect).not.toHaveBeenCalled();
    expect(removeConnectionForTab).not.toHaveBeenCalled();
  });

  it('still removes state when a best-effort disconnect throws', () => {
    const removeConnectionForTab = vi.fn();

    cleanupConnectionLifecycle('tab-1', {
      connectionIdForTab: () => 'connection-1',
      disconnect: () => {
        throw new Error('already closed');
      },
      removeConnectionForTab,
    });

    expect(removeConnectionForTab).toHaveBeenCalledWith('tab-1');
  });
});

describe('withConnectionManager', () => {
  // The bound-manager table is module state: start each case from a fresh one.
  beforeEach(() => vi.resetModules());

  it('calls a bound manager synchronously, without loading it', async () => {
    const { bindConnectionManager, withConnectionManager } = await import(
      '../connection-lifecycle'
    );
    const manager = { disconnect: vi.fn() };
    const load = vi.fn(async () => manager);
    bindConnectionManager('websocket', manager);

    const result = withConnectionManager('websocket', load, (m) => m.disconnect('connection-1'));

    expect(result).toBeUndefined();
    expect(manager.disconnect).toHaveBeenCalledWith('connection-1');
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the manager first when its module has not bound yet', async () => {
    const { withConnectionManager } = await import('../connection-lifecycle');
    const manager = { disconnect: vi.fn() };
    const load = vi.fn(async () => manager);

    const result = withConnectionManager('kafka', load, (m) => m.disconnect('connection-1'));

    expect(manager.disconnect).not.toHaveBeenCalled();
    await result;
    expect(load).toHaveBeenCalledOnce();
    expect(manager.disconnect).toHaveBeenCalledWith('connection-1');
  });

  it('keeps managers of different protocols apart', async () => {
    const { bindConnectionManager, withConnectionManager } = await import(
      '../connection-lifecycle'
    );
    const sse = { disconnect: vi.fn() };
    const mqtt = { disconnect: vi.fn() };
    bindConnectionManager('sse', sse);

    await withConnectionManager(
      'mqtt',
      async () => mqtt,
      (m) => m.disconnect('c')
    );

    expect(sse.disconnect).not.toHaveBeenCalled();
    expect(mqtt.disconnect).toHaveBeenCalledWith('c');
  });
});

describe('tabStoreConnectionLifecycle', () => {
  function storeWith(status: string | undefined) {
    const state = {
      connectionByTabId: { 'tab-1': 'connection-1' } as Record<string, string | undefined>,
      connections: (status ? { 'connection-1': { status } } : {}) as Record<
        string,
        { status: string } | undefined
      >,
      cleanupConnectionForTab: vi.fn(),
    };
    return { getState: () => state, state };
  }

  it('maps a tab to its connection and reports it live only while open', () => {
    const disconnect = vi.fn();
    const connected = storeWith('connected');
    const lifecycle = tabStoreConnectionLifecycle(connected, disconnect);

    expect(lifecycle.connectionIdForTab('tab-1')).toBe('connection-1');
    expect(lifecycle.connectionIdForTab('tab-2')).toBeUndefined();
    expect(lifecycle.isLive?.('tab-1')).toBe(true);
    expect(
      tabStoreConnectionLifecycle(storeWith('disconnected'), disconnect).isLive?.('tab-1')
    ).toBe(false);
    expect(tabStoreConnectionLifecycle(storeWith(undefined), disconnect).isLive?.('tab-1')).toBe(
      false
    );
  });

  it('disconnects through the given callback and cleans the store', () => {
    const disconnect = vi.fn();
    const store = storeWith('connected');

    cleanupConnectionLifecycle('tab-1', tabStoreConnectionLifecycle(store, disconnect));

    expect(disconnect).toHaveBeenCalledWith('connection-1');
    expect(store.state.cleanupConnectionForTab).toHaveBeenCalledWith('tab-1');
  });
});
