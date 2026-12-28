import { beforeEach, describe, expect, it } from 'vitest';
import { filterSocketIOEvents } from '@/features/socketio/lib/eventFilter';
import {
  migrateConnectionOptions,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';

const filteredEvents = (id: string) => {
  const { connections, eventFilter, searchQuery } = useSocketIOStore.getState();
  return filterSocketIOEvents(connections[id]!.events, eventFilter, searchQuery);
};

describe('useSocketIOStore', () => {
  beforeEach(() => {
    useSocketIOStore.setState({
      connections: {},
      activeConnectionId: null,
      eventFilter: 'all',
      searchQuery: '',
    });
  });

  it('creates connections with sensible defaults', () => {
    const id = useSocketIOStore.getState().createConnection('https://example.com');
    const conn = useSocketIOStore.getState().connections[id];
    expect(conn).toBeDefined();
    expect(conn!.url).toBe('https://example.com');
    expect(conn!.namespace).toBe('/');
    expect(conn!.transports).toEqual(['websocket', 'polling']);
    expect(conn!.status).toBe('disconnected');
    expect(conn!.autoReconnect).toBe(true);
  });

  it('addEvent appends to the events list and setKv replaces a key/value list', () => {
    const id = useSocketIOStore.getState().createConnection();
    const s = useSocketIOStore.getState();
    s.addEvent(id, { direction: 'sent', eventName: 'msg', args: ['hello'] });
    s.addEvent(id, { direction: 'received', eventName: 'msg', args: ['world'] });
    const events = useSocketIOStore.getState().connections[id]!.events;
    expect(events).toHaveLength(2);
    expect(events[0]!.direction).toBe('sent');
    expect(events[1]!.args).toEqual(['world']);

    const auth = [{ id: 'kv1', key: 'token', value: 'abc', enabled: true }];
    s.setKv(id, 'auth', auth);
    expect(useSocketIOStore.getState().connections[id]!.auth).toEqual(auth);
    expect(useSocketIOStore.getState().connections[id]!.query).toEqual([]);
    s.setKv(id, 'auth', []);
    expect(useSocketIOStore.getState().connections[id]!.auth).toHaveLength(0);
    s.setKv('missing', 'auth', auth);
  });

  it('resolveAck appends an ack row and marks the original sent row resolved', () => {
    const id = useSocketIOStore.getState().createConnection();
    const s = useSocketIOStore.getState();
    s.addEvent(id, { direction: 'sent', eventName: 'rpc', args: [1], ackId: 'ack-1' });
    s.resolveAck(id, 'ack-1', [{ ok: true }], 'ok');

    const events = useSocketIOStore.getState().connections[id]!.events;
    expect(events).toHaveLength(2);
    const sent = events.find((e) => e.direction === 'sent');
    const ack = events.find((e) => e.direction === 'ack');
    expect(sent!.ackStatus).toBe('ok');
    expect(ack!.ackStatus).toBe('ok');
    expect(ack!.args).toEqual([{ ok: true }]);
  });

  it('the event log filters by direction and search query', () => {
    const id = useSocketIOStore.getState().createConnection();
    const s = useSocketIOStore.getState();
    s.addEvent(id, { direction: 'sent', eventName: 'chat', args: ['hi'] });
    s.addEvent(id, { direction: 'received', eventName: 'chat', args: ['bye'] });
    s.addEvent(id, { direction: 'system', eventName: '<system>', args: ['connected'] });

    s.setEventFilter('received');
    expect(filteredEvents(id)).toHaveLength(1);

    s.setEventFilter('all');
    s.setSearchQuery('connected');
    const matches = filteredEvents(id);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.direction).toBe('system');
  });

  it('removeConnection clears the activeConnectionId if it pointed at the removed connection', () => {
    const id = useSocketIOStore.getState().createConnection();
    expect(useSocketIOStore.getState().activeConnectionId).toBe(id);
    useSocketIOStore.getState().removeConnection(id);
    expect(useSocketIOStore.getState().activeConnectionId).toBeNull();
    expect(useSocketIOStore.getState().connections[id]).toBeUndefined();
  });

  it('addSubscribedEvent dedupes', () => {
    const id = useSocketIOStore.getState().createConnection();
    const s = useSocketIOStore.getState();
    s.addSubscribedEvent(id, 'foo');
    s.addSubscribedEvent(id, 'foo');
    s.addSubscribedEvent(id, 'bar');
    expect(useSocketIOStore.getState().connections[id]!.subscribedEvents).toEqual(['foo', 'bar']);
  });

  describe('ensureConnectionForTab / cleanupConnectionForTab', () => {
    beforeEach(() => {
      const store = useSocketIOStore.getState();
      Object.keys(store.connections).forEach((id) => store.removeConnection(id));
    });

    it('binds a tabId to a fresh connection', () => {
      const id = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      const state = useSocketIOStore.getState();
      expect(state.connectionByTabId['tab-A']).toBe(id);
      expect(state.activeConnectionId).toBe(id);
    });

    it('is idempotent', () => {
      const a = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      const b = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      expect(a).toBe(b);
    });

    it('two tabs get independent connections', () => {
      const a = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      const b = useSocketIOStore.getState().ensureConnectionForTab('tab-B');
      expect(a).not.toBe(b);
    });

    it('cleanupConnectionForTab removes both the connection and the mapping', () => {
      const id = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      useSocketIOStore.getState().cleanupConnectionForTab('tab-A');
      const state = useSocketIOStore.getState();
      expect(state.connections[id]).toBeUndefined();
      expect(state.connectionByTabId['tab-A']).toBeUndefined();
    });

    it('removeConnection prunes the tab mapping pointing at the deleted id', () => {
      const id = useSocketIOStore.getState().ensureConnectionForTab('tab-A');
      useSocketIOStore.getState().removeConnection(id);
      expect(useSocketIOStore.getState().connectionByTabId['tab-A']).toBeUndefined();
    });
  });
});

describe('migrateConnectionOptions (v2 → v3)', () => {
  it('fills the options added for #847 without touching existing fields', () => {
    const out = migrateConnectionOptions({
      connections: {
        a: { id: 'a', url: '{{base}}', auth: [], emitOptions: { volatile: true } },
        b: { id: 'b', authMode: 'json', authJson: '{"x":1}', reconnectionDelayMax: 1 },
      },
    }) as { connections: Record<string, Record<string, unknown>> };
    expect(out.connections.a).toMatchObject({
      url: '{{base}}',
      authMode: 'kv',
      authJson: '{}',
      reconnectionDelayMax: 5_000,
      randomizationFactor: 0.5,
      emitOptions: { volatile: true, compress: true, ackTimeoutMs: 15_000 },
    });
    expect(out.connections.b).toMatchObject({
      authMode: 'json',
      authJson: '{"x":1}',
      reconnectionDelayMax: 1,
    });
  });

  it('tolerates malformed state', () => {
    expect(migrateConnectionOptions(null)).toBeNull();
    expect(migrateConnectionOptions({ connections: [] })).toEqual({ connections: {} });
  });
});

describe('markServerAckReplied', () => {
  it('flags the matching received event', () => {
    const s = useSocketIOStore.getState();
    const id = s.createConnection();
    s.addEvent(id, { direction: 'received', eventName: 'q', args: [], serverAckId: 'srv-1' });
    s.markServerAckReplied(id, 'srv-1');
    expect(useSocketIOStore.getState().connections[id]?.events[0]?.serverAckReplied).toBe(true);
    s.removeConnection(id);
  });
});
