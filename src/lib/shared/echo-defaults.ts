// Source of truth for the hostname is echo/wrangler.jsonc routes[0].pattern.
// Self-hosted Docker builds can override every URL via VITE_ECHO_* env vars
// at build time (see vite.config.mts) so internal-only deployments don't
// surface placeholders that resolve to the public echo server.
const ECHO_BASE = 'https://echo.restura.dev';

function withFallback(override: string | undefined, fallback: string): string {
  return override && override.length > 0 ? override : fallback;
}

export const ECHO_URLS = {
  http: withFallback(import.meta.env.VITE_ECHO_HTTP_URL, `${ECHO_BASE}/anything`),
  grpc: withFallback(import.meta.env.VITE_ECHO_GRPC_URL, ECHO_BASE),
  graphql: withFallback(import.meta.env.VITE_ECHO_GRAPHQL_URL, `${ECHO_BASE}/graphql`),
  websocket: withFallback(import.meta.env.VITE_ECHO_WS_URL, 'wss://echo.restura.dev/ws'),
  sse: withFallback(import.meta.env.VITE_ECHO_SSE_URL, `${ECHO_BASE}/sse`),
  socketio: withFallback(import.meta.env.VITE_ECHO_SOCKETIO_URL, ECHO_BASE),
  mcp: withFallback(import.meta.env.VITE_ECHO_MCP_URL, `${ECHO_BASE}/mcp`),
} as const;

/** A query the echo server answers, so a new GraphQL request runs as it opens. */
export const ECHO_GRAPHQL_QUERY =
  'query Echo {\n  echo(message: "hello") {\n    message\n    operation\n    timestamp\n  }\n}';
