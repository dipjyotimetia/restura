import { describe, expect, it } from 'vitest';
import { jsonRpcErrorToMessage, parseJsonRpcError, validateMcpSpec } from './mcp-proxy';

describe('validateMcpSpec', () => {
  it('rejects unknown transport', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'invalid' as 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(400);
  });

  it('rejects missing jsonRpc method', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { id: 1 } as { method: string; id: number },
      },
      false
    );
    expect(r.ok).toBe(false);
  });

  it('rejects missing jsonRpc id', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'foo' } as { method: string; id: number },
      },
      false
    );
    expect(r.ok).toBe(false);
  });

  it('allows a notification without an id and omits id from the envelope', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'notifications/cancelled', params: { requestId: 3 } },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(JSON.parse(r.body)).toEqual({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 3 },
      });
    }
  });

  it('rejects http-sse without postEndpoint', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'http-sse',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/postEndpoint/);
  });

  it('rejects URL pointing to private IP', () => {
    const r = validateMcpSpec(
      {
        url: 'http://10.0.0.1',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(false);
  });

  it('uses postEndpoint for http-sse transport', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com/sse',
        transport: 'http-sse',
        postEndpoint: 'https://example.com/messages',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.targetUrl).toBe('https://example.com/messages');
  });

  it('uses url for streamable-http transport', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com/mcp',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.targetUrl).toBe('https://example.com/mcp');
  });

  it('strips Cookie under MCP policy', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        headers: { Cookie: 'sess=1', 'X-Auth': 'token' },
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.headers.Cookie).toBeUndefined();
      expect(r.headers['X-Auth']).toBe('token');
    }
  });

  it('builds JSON-RPC envelope with params', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/call', params: { tool: 'x' }, id: 'abc' },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const parsed = JSON.parse(r.body);
      expect(parsed).toEqual({
        jsonrpc: '2.0',
        id: 'abc',
        method: 'tools/call',
        params: { tool: 'x' },
      });
    }
  });

  it('builds JSON-RPC envelope omitting params when undefined', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const parsed = JSON.parse(r.body);
      expect(parsed).toEqual({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect('params' in parsed).toBe(false);
    }
  });

  it('forwards Mcp-Session-Id when sessionId provided', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        sessionId: 'sess-123',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.headers['Mcp-Session-Id']).toBe('sess-123');
    }
  });

  it('caps timeout at 120 seconds', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        timeout: 999_999,
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.timeoutMs).toBe(120_000);
  });

  it('uses default 60 second timeout when none specified', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.timeoutMs).toBe(60_000);
  });

  it.each([0, -5, Number.NaN])('treats a non-positive timeout (%s) as the default', (timeout) => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        timeout,
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.timeoutMs).toBe(60_000);
  });

  it('always sets Content-Type and Accept headers', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.headers['Content-Type']).toBe('application/json');
      expect(r.headers.Accept).toBe('application/json, text/event-stream');
    }
  });

  it('lets a differently-cased user Content-Type / Accept replace the defaults', () => {
    const r = validateMcpSpec(
      {
        url: 'https://example.com',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
        headers: { 'content-type': 'application/json; charset=utf-8', accept: 'text/event-stream' },
      },
      false
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      const names = Object.keys(r.headers).map((k) => k.toLowerCase());
      expect(names.filter((n) => n === 'content-type')).toHaveLength(1);
      expect(names.filter((n) => n === 'accept')).toHaveLength(1);
      expect(r.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(r.headers.accept).toBe('text/event-stream');
    }
  });

  it('localhost rejected when allowLocalhost=false', () => {
    const r = validateMcpSpec(
      {
        url: 'http://localhost:3000',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      false
    );
    expect(r.ok).toBe(false);
  });

  it('localhost allowed when allowLocalhost=true', () => {
    const r = validateMcpSpec(
      {
        url: 'http://localhost:3000',
        transport: 'streamable-http',
        jsonRpc: { method: 'tools/list', id: 1 },
      },
      true
    );
    expect(r.ok).toBe(true);
  });
});

describe('parseJsonRpcError', () => {
  it('accepts a well-formed error and coerces the code to number', () => {
    const parsed = parseJsonRpcError({ code: -32601, message: 'Method not found' });
    expect(parsed).toEqual({ code: -32601, message: 'Method not found' });
  });

  it('preserves the optional data field', () => {
    const parsed = parseJsonRpcError({ code: 1, message: 'm', data: { detail: 'x' } });
    expect(parsed).toEqual({ code: 1, message: 'm', data: { detail: 'x' } });
  });

  it('rejects a non-numeric code', () => {
    expect(parseJsonRpcError({ code: '-32601', message: 'm' })).toBeNull();
  });

  it('rejects a missing message', () => {
    expect(parseJsonRpcError({ code: 1 })).toBeNull();
  });

  it('rejects non-objects', () => {
    expect(parseJsonRpcError(null)).toBeNull();
    expect(parseJsonRpcError('boom')).toBeNull();
    expect(parseJsonRpcError(undefined)).toBeNull();
  });
});

describe('jsonRpcErrorToMessage', () => {
  it('formats a valid error', () => {
    expect(jsonRpcErrorToMessage({ code: -32601, message: 'Method not found' })).toBe(
      'JSON-RPC error -32601: Method not found'
    );
  });

  it('falls back to a message-only payload', () => {
    expect(jsonRpcErrorToMessage({ message: 'just a string' })).toBe('just a string');
  });

  it('falls back to a code-only payload', () => {
    expect(jsonRpcErrorToMessage({ code: 42 })).toBe('JSON-RPC error 42');
  });

  it('returns a generic message for unparseable input', () => {
    expect(jsonRpcErrorToMessage('boom')).toBe('Unknown JSON-RPC error');
    expect(jsonRpcErrorToMessage(null)).toBe('Unknown JSON-RPC error');
  });
});
