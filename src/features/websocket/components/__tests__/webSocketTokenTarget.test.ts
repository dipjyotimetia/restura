import { beforeEach, describe, expect, it } from 'vitest';
import { bindWebSocketTokenTarget } from '@/features/websocket/components/WebSocketConnectionOptions';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import type { AuthConfig } from '@/types';

const oauth2 = (accessToken: string): AuthConfig =>
  ({ type: 'oauth2', oauth2: { grantType: 'client_credentials', accessToken } }) as AuthConfig;

describe('bindWebSocketTokenTarget (#894)', () => {
  let connectionId: string;
  beforeEach(() => {
    connectionId = useWebSocketStore.getState().createConnection('wss://a.example/ws');
    useWebSocketStore.getState().setAuth(connectionId, oauth2(''));
  });

  it("writes an issued token into the connection's own auth", () => {
    const write = bindWebSocketTokenTarget(connectionId);
    write((current) => ({ ...current, oauth2: { ...current.oauth2!, accessToken: 'tok' } }));
    expect(useWebSocketStore.getState().connections[connectionId]?.auth).toMatchObject({
      type: 'oauth2',
      oauth2: { accessToken: 'tok' },
    });
  });

  it('drops the token when the connection is gone or the writer declines', () => {
    const write = bindWebSocketTokenTarget(connectionId);
    write(() => null);
    expect(useWebSocketStore.getState().connections[connectionId]?.auth).toEqual(oauth2(''));
    useWebSocketStore.getState().removeConnection(connectionId);
    expect(() => write(() => oauth2('late'))).not.toThrow();
    expect(useWebSocketStore.getState().connections[connectionId]).toBeUndefined();
  });
});
