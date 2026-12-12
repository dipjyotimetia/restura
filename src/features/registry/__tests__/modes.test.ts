import { describe, expect, it } from 'vitest';
import {
  MODE_DESCRIPTORS,
  MODES_IN_COMMAND_ORDER,
  MODES_IN_MENU_ORDER,
  protocolRunTraits,
} from '../modes';

describe('MODE_DESCRIPTORS', () => {
  it('keeps the new-request menu order', () => {
    expect(MODES_IN_MENU_ORDER).toEqual([
      'http',
      'graphql',
      'grpc',
      'websocket',
      'socketio',
      'sse',
      'mcp',
      'kafka',
      'mqtt',
    ]);
  });

  it('uses the menu order and "New … request" labels in the palette', () => {
    expect(MODES_IN_COMMAND_ORDER).toEqual(MODES_IN_MENU_ORDER);
    expect(MODES_IN_COMMAND_ORDER.map((m) => MODE_DESCRIPTORS[m].commandLabel)).toEqual([
      'New HTTP request',
      'New GraphQL request',
      'New gRPC request',
      'New WebSocket request',
      'New Socket.IO request',
      'New SSE request',
      'New MCP request',
      'New Kafka request',
      'New MQTT request',
    ]);
  });

  it('gates exactly Kafka and MQTT to desktop', () => {
    const desktopOnly = MODES_IN_MENU_ORDER.filter((m) => MODE_DESCRIPTORS[m].desktopOnly);
    expect(desktopOnly).toEqual(['kafka', 'mqtt']);
  });

  it('matches the collection runner membership today', () => {
    expect(MODES_IN_MENU_ORDER.filter((m) => !MODE_DESCRIPTORS[m].runnable)).toEqual([
      'websocket',
      'socketio',
      'kafka',
      'mqtt',
    ]);
    expect(MODES_IN_MENU_ORDER.filter((m) => MODE_DESCRIPTORS[m].honorsSkipRequest)).toEqual([
      'http',
      'graphql',
      'grpc',
      'sse',
      'mcp',
    ]);
  });
});

describe('protocolRunTraits', () => {
  it('reads a known protocol from its descriptor', () => {
    expect(protocolRunTraits('websocket').runnable).toBe(false);
    expect(protocolRunTraits('sse')).toMatchObject({ runnable: true, honorsSkipRequest: true });
    // MQTT's registry runRequest throws, so the runner must skip it, not call it.
    expect(protocolRunTraits('mqtt').runnable).toBe(false);
    expect(protocolRunTraits('grpc').honorsSkipRequest).toBe(true);
  });

  it('treats an unknown or inherited name as no trait, not an Object member', () => {
    for (const id of ['nope', 'constructor', 'toString']) {
      expect(protocolRunTraits(id)).toEqual({ runnable: true, honorsSkipRequest: false });
    }
  });
});
