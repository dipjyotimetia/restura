/**
 * Restura echo Worker — controlled upstream for cross-cutting integration tests.
 *
 * Hosts: HTTP, GraphQL, SSE, plain WebSocket, Socket.IO, gRPC (native, gRPC-Web
 * and Connect), MCP over streamable HTTP, and OpenAI/Anthropic-shaped AI chat
 * endpoints (`/v1/chat/completions`, `/v1/messages`).
 */

import type { RateLimitBinding } from '@shared/protocol/rate-limiter';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { handleAnthropicChat, handleOpenAiChat } from './handlers/ai';
import { connectEcho } from './handlers/connect';
import { graphqlEcho } from './handlers/graphql';
import { httpEcho } from './handlers/http';
import { mcpEcho } from './handlers/mcp';
import { socketIoEcho } from './handlers/socketio';
import { sseEcho } from './handlers/sse';
import { websocketEcho } from './handlers/websocket';
import { rateLimitMiddleware } from './middleware/rateLimiter';

export type EchoEnv = {
  ENVIRONMENT?: string;
  SOCKET_IO_SESSIONS: DurableObjectNamespace;
  REQUEST_LIMITER?: RateLimitBinding;
  POLL_LIMITER?: RateLimitBinding;
  POLLING_SESSION_LIMITER?: RateLimitBinding;
};

const app = new Hono<{ Bindings: EchoEnv }>();

app.use('*', cors({ origin: '*' }));
app.use('*', rateLimitMiddleware);

app.get('/ws', websocketEcho);
app.get('/sse', sseEcho);
app.all('/socket.io/', socketIoEcho);
app.all('/mcp', mcpEcho);
app.all('/graphql', graphqlEcho);
app.post('/v1/chat/completions', handleOpenAiChat);
app.post('/v1/messages', handleAnthropicChat);

app.use('/*', async (c, next) => {
  const res = await connectEcho(c.req.raw);
  if (res !== null) return res;
  return next();
});
app.all('*', httpEcho);

// Wrangler finds the Durable Object class by its export here.
export { SocketIoSessionObject } from './handlers/socketio';
export default app;
