/**
 * MCP paths that could hang a run, and the env-proxy SSRF gap:
 *  - the agent's MCP connect honours `timeoutMs` (a legacy SSE server that
 *    never sends `endpoint`);
 *  - closing a streamable-HTTP session does not wait on a DELETE that never
 *    gets an answer;
 *  - with an env proxy set, the session dispatches through the guarded
 *    default dispatcher, never undici's unguarded global one.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spy = vi.hoisted(() => ({ guardedCalls: 0 }));
vi.mock('../undiciFetcher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../undiciFetcher.js')>();
  return {
    ...actual,
    guardedDefaultDispatcher: (...args: Parameters<typeof actual.guardedDefaultDispatcher>) => {
      spy.guardedCalls++;
      return actual.guardedDefaultDispatcher(...args);
    },
  };
});

import { connectCliMcpClient } from '../agentMcpClient';
import { openCliMcpSession } from '../mcpSession';

const servers: Server[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A streamable-HTTP MCP server that answers initialize and never answers DELETE. */
async function streamableServer(onRequest?: () => void) {
  return listen((req, res) => {
    onRequest?.();
    if (req.method === 'DELETE') return; // never answered
    if (req.method === 'GET') return void res.writeHead(405).end();
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      const msg = body ? JSON.parse(body) : {};
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
              capabilities: {},
              serverInfo: { name: 't', version: '1' },
            },
          })
        );
        return;
      }
      if (msg.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found' },
        })
      );
    });
  });
}

describe('MCP deadlines', () => {
  it('times out an agent MCP connect when the SSE endpoint never arrives', async () => {
    const url = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': open\n\n'); // stream open, no `endpoint` event, ever
    });
    const started = Date.now();
    await expect(
      connectCliMcpClient(
        {
          id: 'legacy',
          kind: 'mcp',
          url: `${url}/sse`,
          transport: 'http-sse',
          headers: [],
          readOnly: true,
          allowedTools: ['x'],
        },
        { environment: {}, allowLocalhost: true, timeoutMs: 300 }
      )
    ).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('closes a session whose terminating DELETE is never answered', async () => {
    const url = await streamableServer();
    const session = await openCliMcpSession({
      url: `${url}/mcp`,
      transport: 'streamable-http',
      headers: {},
      allowLocalhost: true,
      timeoutMs: 400,
    });
    const started = Date.now();
    await session.close();
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('MCP with an env proxy', () => {
  it('connects directly to this machine, which the proxy cannot reach', async () => {
    for (const name of ['HTTP_PROXY', 'http_proxy']) vi.stubEnv(name, 'http://127.0.0.1:9');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    const url = await streamableServer();
    const session = await openCliMcpSession({
      url: `${url}/mcp`,
      transport: 'streamable-http',
      headers: {},
      allowLocalhost: true,
      timeoutMs: 2000,
    });
    await session.close();
  });

  it('dispatches a proxied session through the guarded default dispatcher', async () => {
    for (const name of ['HTTP_PROXY', 'http_proxy']) vi.stubEnv(name, 'http://127.0.0.1:9');
    vi.stubEnv('NO_PROXY', '');
    vi.stubEnv('no_proxy', '');
    const before = spy.guardedCalls;
    await expect(
      openCliMcpSession({
        url: 'http://mcp.corp.invalid/mcp',
        transport: 'streamable-http',
        headers: {},
        allowLocalhost: true,
        allowPrivateIps: false,
        timeoutMs: 2000,
      })
    ).rejects.toThrow();
    expect(spy.guardedCalls).toBeGreaterThan(before);
  });
});
