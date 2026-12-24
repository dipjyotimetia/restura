import { describe, expect, it } from 'vitest';
import { mergeWsSubprotocols } from './ws-subprotocols';

describe('mergeWsSubprotocols', () => {
  it('moves a Sec-WebSocket-Protocol row into the subprotocols, each once', () => {
    expect(
      mergeWsSubprotocols({ 'X-A': '1', 'sec-websocket-PROTOCOL': 'chat, graphql-ws ,' }, ['chat'])
    ).toEqual({ headers: { 'X-A': '1' }, protocols: ['chat', 'graphql-ws'] });
  });

  it('leaves a handshake without that row as it is', () => {
    expect(mergeWsSubprotocols({ 'X-A': '1' }, [])).toEqual({
      headers: { 'X-A': '1' },
      protocols: [],
    });
  });
});
