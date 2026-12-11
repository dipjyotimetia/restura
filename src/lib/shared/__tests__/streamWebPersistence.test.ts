// #928: WebSocket / Socket.IO / MCP credentials must not reach web IndexedDB in
// plaintext. Real pipeline: store -> partialize -> Dexie adapter -> fake IndexedDB.
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/lib/shared/dexie-storage');

import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { db } from '@/lib/shared/database';
import { scrubPersistedConnections } from '../streamWebPersistence';

const BEARER = 'ws-plaintext-bearer-0001';
const AUTH_VAL = 'sio-plaintext-auth-0002';
const JSON_VAL = 'sio-plaintext-json-0003';
const QUERY_VAL = 'sio-plaintext-query-0004';
const URL_SECRET = 'stream-url-secret-0005';
const MCP_HDR = 'mcp-plaintext-header-0006';

type Table = 'websocketConnections' | 'socketioConnections' | 'mcpConnections';

async function rawRow(table: Table, key: string, marker: string): Promise<string> {
  let data = '';
  await vi.waitFor(
    async () => {
      const row = (await db[table].get(key)) as { encryptedData?: string } | undefined;
      expect(row?.encryptedData).toContain(marker);
      data = row?.encryptedData ?? '';
    },
    { timeout: 5000 }
  );
  return data;
}

describe('stream credentials are not persisted to web IndexedDB (#928)', () => {
  beforeEach(async () => {
    await db.clearAllData();
  });
  afterAll(async () => {
    await db.delete();
  });

  it('WebSocket handshake headers and URL secrets are stored redacted', async () => {
    const id = useWebSocketStore
      .getState()
      .createConnection(`wss://u:${URL_SECRET}@ws.example.com/x?api_key=${URL_SECRET}`);
    useWebSocketStore.getState().setHeaders(id, [
      { id: 'a', key: 'Authorization', value: `Bearer ${BEARER}`, enabled: true },
      { id: 'b', key: 'X-Auth', value: '{{token}}', enabled: true },
      { id: 'c', key: 'X-Tenant', value: 'tenant-visible', enabled: true },
    ]);
    // The session keeps the credential in memory so the connection still works.
    expect(useWebSocketStore.getState().connections[id]?.headers[0]?.value).toContain(BEARER);

    const stored = await rawRow('websocketConnections', 'websocket-storage', 'tenant-visible');
    expect(stored).not.toContain(BEARER);
    expect(stored).not.toContain(URL_SECRET);
    // A `{{var}}` pointer is not a secret and survives.
    expect(stored).toContain('{{token}}');
  });

  it('WebSocket auth secrets are stored redacted (#894)', async () => {
    const id = useWebSocketStore.getState().createConnection('wss://ws.example.com/auth');
    useWebSocketStore.getState().setAuth(id, {
      type: 'basic',
      basic: { username: 'auth-user-visible', password: BEARER },
    });
    expect(useWebSocketStore.getState().connections[id]?.auth?.basic?.password).toBe(BEARER);
    const stored = await rawRow('websocketConnections', 'websocket-storage', 'auth-user-visible');
    expect(stored).not.toContain(BEARER);
  });

  it('Socket.IO auth, authJson, query and extraHeaders are stored redacted', async () => {
    const id = useSocketIOStore.getState().createConnection('https://sio.example.com');
    const s = useSocketIOStore.getState();
    s.setKv(id, 'auth', [{ id: 'a', key: 'userId', value: AUTH_VAL, enabled: true }]);
    s.setKv(id, 'query', [
      { id: 'q', key: 'access_token', value: QUERY_VAL, enabled: true },
      { id: 'q2', key: 'room', value: 'room-visible', enabled: true },
    ]);
    s.setKv(id, 'extraHeaders', [
      { id: 'h', key: 'Authorization', value: `Bearer ${BEARER}`, enabled: true },
    ]);
    s.updateConnectionField(id, 'authJson', JSON.stringify({ token: JSON_VAL }));

    const stored = await rawRow('socketioConnections', 'socketio-storage', 'room-visible');
    for (const secret of [AUTH_VAL, QUERY_VAL, BEARER, JSON_VAL]) {
      expect(stored).not.toContain(secret);
    }
    // In-memory state is untouched.
    expect(useSocketIOStore.getState().connections[id]?.auth[0]?.value).toBe(AUTH_VAL);
  });

  it('MCP connection headers stay redacted', async () => {
    const id = useMcpStore.getState().createConnection('https://mcp.example.com/mcp');
    useMcpStore.getState().setHeaders(id, [
      { id: 'h', key: 'Authorization', value: `Bearer ${MCP_HDR}`, enabled: true },
      { id: 'h2', key: 'X-Tenant', value: 'tenant-visible', enabled: true },
    ]);
    const stored = await rawRow('mcpConnections', 'mcp-storage', 'tenant-visible');
    expect(stored).not.toContain(MCP_HDR);
  });
});

describe('legacy blobs are scrubbed by the migration step (web)', () => {
  const row = (value: string, key = 'Authorization') => [{ id: 'r', key, value, enabled: true }];
  const cases = [
    ['websocket', useWebSocketStore, 2, { headers: row(BEARER) }, [BEARER]],
    ['mcp', useMcpStore, 1, { headers: row(BEARER) }, [BEARER]],
    [
      'socketio',
      useSocketIOStore,
      3,
      {
        auth: row(AUTH_VAL, 'userId'),
        authJson: JSON.stringify({ token: JSON_VAL }),
        query: row(QUERY_VAL, 'access_token'),
        extraHeaders: row(BEARER),
      },
      [AUTH_VAL, JSON_VAL, QUERY_VAL, BEARER],
    ],
  ] as const;

  for (const [label, store, fromVersion, fields, secrets] of cases) {
    it(`${label}: a pre-redaction blob loses plaintext on migrate`, async () => {
      const legacy = {
        connections: {
          c1: {
            id: 'c1',
            url: `https://x.example.com/?api_key=${URL_SECRET}`,
            ...fields,
          },
        },
        activeConnectionId: 'c1',
      };
      const migrated = await store.persist
        .getOptions()
        .migrate?.(structuredClone(legacy), fromVersion);
      const json = JSON.stringify(migrated);
      for (const secret of [...secrets, URL_SECRET]) {
        expect(json).not.toContain(secret);
      }
    });
  }

  it('desktop blobs are left alone', () => {
    (window as { electron?: unknown }).electron = { isElectron: true };
    const state = { connections: { c: { headers: [{ key: 'Authorization', value: BEARER }] } } };
    expect(scrubPersistedConnections(state, (c) => c)).toBe(state);
  });
});

afterEach(() => {
  delete (window as { electron?: unknown }).electron;
});
