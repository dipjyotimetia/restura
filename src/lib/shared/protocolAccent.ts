import type { RequestMode } from '@/types';

/**
 * Accent colour per protocol, for the "Match accent to protocol" appearance
 * setting. These are the dark-theme branches of the `--color-proto-*` tokens
 * in globals.css (a test keeps them in step): the bright variants, like the
 * accent presets. Light mode clamps them to a text-safe ink in CSS
 * (`--sp-accent-ink`), the same way it handles the presets.
 */
export const PROTOCOL_ACCENTS: Readonly<Record<RequestMode, string>> = {
  http: '#3d8fe4',
  grpc: '#39b26f',
  websocket: '#988bdd',
  graphql: '#dd7aa2',
  mcp: '#d8953d',
  sse: '#2ba9c2',
  kafka: '#e8664a',
  socketio: '#c97ad6',
  mqtt: '#a0ae2e',
};

/** The globals.css token each protocol accent mirrors. */
export const PROTOCOL_ACCENT_TOKENS: Readonly<Record<RequestMode, string>> = {
  http: '--color-proto-http',
  grpc: '--color-proto-grpc',
  websocket: '--color-proto-ws',
  graphql: '--color-proto-gql',
  mcp: '--color-proto-mcp',
  sse: '--color-proto-sse',
  kafka: '--color-proto-kafka',
  socketio: '--color-proto-socketio',
  mqtt: '--color-proto-mqtt',
};
