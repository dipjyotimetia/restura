import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { bindLocalhost, closeServer, readJson } from '../utils/serverHelpers';

/**
 * Hand-written 2025-era MCP server for replies the SDK's `McpServer` will not
 * produce: Pydantic-style schemas (`$ref`, `Optional[...]`), output that breaks
 * its own `outputSchema`, `-32002` for a missing resource, and a session that is
 * forgotten (`404`, as after a restart).
 */
export interface MockMcpRawServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
  /** Forget every session: the next request with an old id gets a 404. */
  forgetSessions: () => void;
  /** Sessions the client ended with `DELETE`. */
  deletedSessions: () => string[];
  initializeCount: () => number;
  /** `clientInfo.version` of the last `initialize`. */
  clientVersion: () => string | undefined;
  /** Arguments of every `tools/call`, in order. */
  toolArguments: () => unknown[];
  /** Requests ended with `notifications/cancelled`. */
  cancelledCount: () => number;
  subscribedUris: () => string[];
}

interface RpcMessage {
  id?: string | number;
  method: string;
  params?: { name?: string; arguments?: unknown; uri?: string; requestId?: string | number };
}

export const LONG_TOOL_NAME = `long_${'tool_name_'.repeat(9)}end`;

/** What FastMCP emits for `book(guest: Guest, room: Room, note: str | None = None)`. */
const BOOK_SCHEMA = {
  type: 'object',
  $defs: {
    Guest: {
      type: 'object',
      title: 'Guest',
      properties: { name: { type: 'string' }, nights: { type: 'integer' } },
      required: ['name', 'nights'],
    },
    Room: { type: 'string', title: 'Room', enum: ['single', 'double'] },
  },
  properties: {
    guest: { $ref: '#/$defs/Guest' },
    room: { $ref: '#/$defs/Room' },
    note: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null, title: 'Note' },
  },
  required: ['guest', 'room'],
};

const COUNT_SCHEMA = {
  type: 'object',
  properties: { n: { type: 'integer' } },
  required: ['n'],
};
const NO_ARGS = { type: 'object', properties: {} };

const TOOLS = [
  { name: 'book', description: 'Books a room', inputSchema: BOOK_SCHEMA },
  { name: 'wrong-output', inputSchema: NO_ARGS, outputSchema: COUNT_SCHEMA },
  { name: 'no-output', inputSchema: NO_ARGS, outputSchema: COUNT_SCHEMA },
  { name: 'wait', description: 'Answers only when cancelled', inputSchema: NO_ARGS },
  { name: LONG_TOOL_NAME, inputSchema: NO_ARGS },
];

export async function startMockMcpRawServer(): Promise<MockMcpRawServerHandle> {
  const sessions = new Set<string>();
  const deleted: string[] = [];
  const toolArguments: unknown[] = [];
  const waiting = new Map<string | number, ServerResponse>();
  const subscribed = new Set<string>();
  let initializeCount = 0;
  let cancelledCount = 0;
  let clientVersion: string | undefined;

  const text = (value: string) => ({ content: [{ type: 'text', text: value }] });

  function callTool(name: string | undefined, args: unknown): unknown {
    toolArguments.push(args);
    if (name === 'wrong-output') {
      return { ...text('three'), structuredContent: { n: 'three' } };
    }
    if (name === 'no-output') return text('nothing structured');
    return text(`called ${name}`);
  }

  function reply(message: RpcMessage): { result: unknown } | { error: unknown } {
    const { method, params } = message;
    switch (method) {
      case 'tools/list':
        return { result: { tools: TOOLS } };
      case 'resources/list':
        return { result: { resources: [{ uri: 'raw://gone', name: 'gone' }] } };
      case 'resources/templates/list':
        return { result: { resourceTemplates: [] } };
      case 'resources/subscribe':
        if (params?.uri) subscribed.add(params.uri);
        return { result: {} };
      case 'resources/read':
        return {
          error: { code: -32002, message: 'Resource not found', data: { uri: params?.uri } },
        };
      case 'tools/call':
        return { result: callTool(params?.name, params?.arguments) };
      default:
        return { error: { code: -32601, message: `Method not found: ${method}` } };
    }
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(body));
      };
      const id = req.headers['mcp-session-id'];
      const sessionId = typeof id === 'string' ? id : undefined;
      if (req.method === 'POST') {
        const message = (await readJson(req)) as RpcMessage;
        if (message.method === 'initialize') {
          initializeCount += 1;
          const params = message.params as {
            protocolVersion?: string;
            clientInfo?: { version?: string };
          };
          clientVersion = params.clientInfo?.version;
          const created = randomUUID();
          sessions.add(created);
          const result = {
            protocolVersion: params.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {}, resources: { subscribe: true } },
            serverInfo: { name: 'restura-mock-mcp-raw', version: '0.0.1' },
          };
          return json(
            200,
            { jsonrpc: '2.0', id: message.id, result },
            { 'mcp-session-id': created }
          );
        }
        // No session id: the client's 2026-07-28 probe, which this era rejects.
        if (!sessionId) return json(400, { error: 'missing session' });
        if (!sessions.has(sessionId)) return json(404, { error: 'unknown session' });
        if (message.id === undefined) {
          const { requestId } = message.params ?? {};
          if (message.method === 'notifications/cancelled' && requestId !== undefined) {
            cancelledCount += 1;
            waiting.get(requestId)?.end();
            waiting.delete(requestId);
          }
          res.writeHead(202).end();
          return;
        }
        if (message.method === 'tools/call' && message.params?.name === 'wait') {
          waiting.set(message.id, res);
          return;
        }
        return json(200, { jsonrpc: '2.0', id: message.id, ...reply(message) });
      }
      if (req.method === 'DELETE' && sessionId) {
        // Answer late: a client that closes at once would abort the request.
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (req.socket.destroyed) return;
        if (sessions.delete(sessionId)) deleted.push(sessionId);
        res.writeHead(200).end();
        return;
      }
      res.writeHead(405).end();
    })().catch((err) => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    });
  });

  const port = await bindLocalhost(server);
  return {
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    close: () => {
      for (const res of waiting.values()) res.end();
      return closeServer(server);
    },
    forgetSessions: () => {
      sessions.clear();
      subscribed.clear();
    },
    deletedSessions: () => [...deleted],
    initializeCount: () => initializeCount,
    clientVersion: () => clientVersion,
    toolArguments: () => [...toolArguments],
    cancelledCount: () => cancelledCount,
    subscribedUris: () => [...subscribed],
  };
}
