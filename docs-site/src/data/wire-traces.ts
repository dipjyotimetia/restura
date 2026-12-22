/**
 * The message pattern of each protocol, drawn by WireTrace.astro. Positions run
 * along a 300-unit line: `sent` marks messages from the client, `received`
 * marks messages from the server. The restura.dev landing page (site/index.html)
 * uses the same drawings, so change both together.
 */
export const wireTraces = {
  http: { label: 'HTTP / REST', color: '#2f8be6', sent: [20, 190], received: [84, 262] },
  graphql: { label: 'GraphQL', color: '#dd5f95', sent: [20, 130], received: [78, 180, 222, 264] },
  grpc: {
    label: 'gRPC',
    color: '#2ba866',
    sent: [20, 46, 104, 176, 202],
    received: [74, 128, 152, 232, 262],
  },
  websocket: {
    label: 'WebSocket',
    color: '#8a7ae0',
    sent: [20, 44, 150, 250],
    received: [84, 100, 186, 204, 222],
  },
  'socket-io': {
    label: 'Socket.IO',
    color: '#b06ad6',
    sent: [20, 140, 220],
    received: [60, 102, 178, 262],
  },
  sse: {
    label: 'Server-Sent Events',
    color: '#22a3bd',
    sent: [20],
    received: [66, 99, 132, 165, 198, 231, 264],
  },
  kafka: {
    label: 'Kafka',
    color: '#e0604f',
    sent: [20, 34, 48, 62],
    received: [176, 190, 204, 218],
  },
  mqtt: { label: 'MQTT', color: '#9a9a2c', sent: [20], received: [70, 150, 238] },
  mcp: { label: 'MCP', color: '#dd8f2a', sent: [20, 100, 180], received: [52, 132, 264] },
} as const satisfies Record<
  string,
  { label: string; color: string; sent: readonly number[]; received: readonly number[] }
>;

export type WireProtocol = keyof typeof wireTraces;

export const isWireProtocol = (value: string): value is WireProtocol =>
  Object.hasOwn(wireTraces, value);
