// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachWebSocketEcho } from '../handlers/websocket';
import app from '../index';
import type { SocketLike } from '../webSocket';

function open() {
  const listeners = new Map<string, (event: { data: unknown }) => void>();
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) =>
      listeners.set(type, listener),
  };
  attachWebSocketEcho(socket as unknown as SocketLike);
  return { socket, receive: (data: unknown) => listeners.get('message')?.({ data }) };
}

describe('websocketEcho', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('echoes text as JSON', () => {
    const { socket, receive } = open();
    receive('hello world');
    const reply = JSON.parse(socket.send.mock.calls[0]?.[0]);
    expect(reply).toMatchObject({ echo: true, received: 'hello world', size: 11 });
    expect(reply.timestamp).toBeDefined();
    expect(reply).not.toHaveProperty('parsed');
  });

  it('includes the parsed value when the text is JSON', () => {
    const { socket, receive } = open();
    receive('{"key":"value"}');
    expect(JSON.parse(socket.send.mock.calls[0]?.[0]).parsed).toEqual({ key: 'value' });
  });

  it('returns binary unchanged', () => {
    const { socket, receive } = open();
    const bytes = new ArrayBuffer(4);
    receive(bytes);
    expect(socket.send).toHaveBeenCalledWith(bytes);
  });

  it('closes on a message that is too large, counted in bytes', () => {
    for (const data of ['x'.repeat(262_145), 'é'.repeat(131_073), new ArrayBuffer(262_145)]) {
      const { socket, receive } = open();
      receive(data);
      expect(socket.close).toHaveBeenCalledWith(1009, expect.any(String));
      expect(socket.send).not.toHaveBeenCalled();
    }
  });

  it('closes a client that sends too many messages in a minute', () => {
    const { socket, receive } = open();
    for (let n = 0; n < 1_000; n++) receive('x');
    vi.advanceTimersByTime(60_000);
    for (let n = 0; n < 1_000; n++) receive('x');
    expect(socket.close).not.toHaveBeenCalled();
    receive('x');
    receive('x');
    expect(socket.close).toHaveBeenCalledExactlyOnceWith(1008, expect.any(String));
    expect(socket.send).toHaveBeenCalledTimes(2_000);
  });

  it('closes after ten minutes without a message', () => {
    const { socket, receive } = open();
    vi.advanceTimersByTime(9 * 60_000);
    receive('still here');
    vi.advanceTimersByTime(9 * 60_000);
    expect(socket.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(socket.close).toHaveBeenCalledWith(1000, expect.any(String));
  });

  it('answers a plain GET with the HTTP echo', async () => {
    const res = await app.request('http://localhost/ws');
    expect(await res.json()).toMatchObject({ echo: true, path: '/ws' });
  });
});
