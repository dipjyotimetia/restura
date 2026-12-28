import { describe, expect, it } from 'vitest';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { defaultRequestForType } from '@/store/useRequestStore';
import { seedUrl } from '../lib/openAs';
import { tabDisplayName } from '../lib/tabStrip';

const nameFor = (url: string) =>
  tabDisplayName({ id: 't', request: { ...defaultRequestForType('http'), url } });

describe('tabDisplayName of an unnamed request', () => {
  it.each([
    ['https://api.test/users?x=1', 'api.test/users'],
    ['localhost:9911/echo', 'localhost:9911/echo'],
    ['api.test:8080/a', 'api.test:8080/a'],
    ['{{base}}/users', '{{base}}/users'],
    ['http://127.0.0.1:9766/{{x}}/é', '127.0.0.1:9766/{{x}}/é'],
    ['http://127.0.0.1:9766/50%', '127.0.0.1:9766/50%'],
  ])('shows %s as %s', (url, name) => expect(nameFor(url)).toBe(name));
});

it.each(['http', 'grpc', 'sse', 'mcp'] as const)(
  'a new %s tab reads "New request": the chip says the protocol',
  (type) => {
    expect(tabDisplayName({ id: 't', request: defaultRequestForType(type) })).toBe('New request');
  }
);

describe('tabDisplayName of a socket tab', () => {
  const socket = (id: string, modeOverride: 'websocket' | 'socketio') =>
    tabDisplayName({ id, modeOverride, request: defaultRequestForType('http') });

  it('is the address once it is not the example any more', () => {
    expect(socket('ws', 'websocket')).toBe('New request');
    seedUrl('ws', 'websocket', ECHO_URLS.websocket);
    expect(socket('ws', 'websocket')).toBe('New request');
    seedUrl('ws2', 'websocket', 'wss://feed.test/prices?token=t');
    expect(socket('ws2', 'websocket')).toBe('feed.test/prices');
    seedUrl('sio', 'socketio', ECHO_URLS.socketio);
    expect(socket('sio', 'socketio')).toBe('New request');
    seedUrl('sio2', 'socketio', 'https://chat.test');
    expect(socket('sio2', 'socketio')).toBe('chat.test');
  });
});
