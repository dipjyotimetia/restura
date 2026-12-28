// @vitest-environment node

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler } from '../mcp';

const app = new Hono<{ Bindings: { ENVIRONMENT?: string } }>();
app.post('/mcp', createMcpHandler());

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('/api/mcp SSE branch', () => {
  it('accepts a null-id JSON-RPC error as the reply (same as the JSON branch)', async () => {
    const event = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(`event: message\ndata: ${JSON.stringify(event)}\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      )
    );
    const res = await app.request(
      '/mcp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://mcp.example.com/mcp',
          transport: 'streamable-http',
          jsonRpc: { method: 'tools/list', id: 1 },
        }),
      },
      {}
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { error?: { code: number } };
    expect(JSON.stringify(json)).toContain('-32700');
  });
});
