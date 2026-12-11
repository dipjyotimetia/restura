import { beforeEach, describe, expect, it, vi } from 'vitest';

const addHistoryItem = vi.hoisted(() => vi.fn());
vi.mock('@/store/useHistoryStore', () => ({
  useHistoryStore: { getState: () => ({ addHistoryItem }) },
}));
const addEntry = vi.hoisted(() => vi.fn());
vi.mock('@/store/useConsoleStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/useConsoleStore')>()),
  useConsoleStore: { getState: () => ({ addEntry }) },
}));

import type { McpRequest, Response } from '@/types';
import { addMcpCallToHistory, HISTORY_MCP_PARAMS_LIMIT, recordMcpCall } from '../mcpCallHistory';
import { parseMcpOperation } from '../mcpOperation';

const request: McpRequest = {
  id: 'mcp-1',
  name: 'Tools',
  type: 'mcp',
  url: 'https://mcp.test/mcp',
  transport: 'streamable-http',
  headers: [],
  auth: { type: 'none' },
};

const call = (method: string, params: unknown, ok = true) => ({
  method,
  params,
  result: ok
    ? { ok: true as const, result: { content: [{ type: 'text', text: 'hi' }] }, durationMs: 12 }
    : { ok: false as const, error: 'boom', durationMs: 3 },
  consoleUrl: request.url,
  requestId: 'conn-1',
  request,
});

const stored = () => addHistoryItem.mock.calls[0] as [McpRequest, Response] | undefined;

describe('MCP calls in history (#904)', () => {
  beforeEach(() => {
    addHistoryItem.mockReset();
    addEntry.mockReset();
  });

  it('records a tool call as the tab request with that call as its operation', () => {
    recordMcpCall(call('tools/call:echo', { text: 'hello' }));
    expect(addEntry).toHaveBeenCalledTimes(1);
    const [saved, response] = stored() ?? [];
    expect(saved?.defaultMethod).toBe('tools/call');
    expect(saved && parseMcpOperation(saved)).toEqual({
      kind: 'tool',
      name: 'echo',
      arguments: { text: 'hello' },
    });
    expect(response).toMatchObject({
      status: 200,
      statusText: 'OK',
      mcpOutcome: 'result',
      time: 12,
    });
    expect(response?.body).toContain('"jsonrpc": "2.0"');
  });

  it('records prompts and resource reads, with failures as status 0', () => {
    addMcpCallToHistory(call('prompts/get:greet', { who: 'me', n: 2 }));
    addMcpCallToHistory(call('resources/read', { uri: 'file:///a.txt' }, false));
    const [prompt, read] = addHistoryItem.mock.calls as Array<[McpRequest, Response]>;
    expect(prompt && parseMcpOperation(prompt[0])).toEqual({
      kind: 'prompt',
      name: 'greet',
      arguments: { who: 'me', n: '2' },
    });
    expect(read && parseMcpOperation(read[0])).toEqual({ kind: 'resource', uri: 'file:///a.txt' });
    expect(read?.[1]).toMatchObject({ status: 0, statusText: 'boom' });
  });

  it('records a prompt with no arguments and a JSON-RPC error reply as status 200', () => {
    addMcpCallToHistory({
      ...call('prompts/get:greet', undefined),
      result: {
        ok: false,
        error: 'Unknown prompt',
        jsonRpcError: { code: -32602, message: 'Unknown prompt' },
        durationMs: 4,
      },
    });
    const [saved, response] = stored() ?? [];
    expect(saved && parseMcpOperation(saved)).toEqual({ kind: 'prompt', name: 'greet' });
    expect(response).toMatchObject({ status: 200, mcpOutcome: 'jsonrpc-error' });
    expect(response?.body).toContain('-32602');
  });

  it('skips control calls and cancelled calls', () => {
    addMcpCallToHistory(call('ping', undefined));
    addMcpCallToHistory(call('logging/setLevel', { level: 'info' }));
    addMcpCallToHistory({
      ...call('tools/call:echo', {}),
      result: { ok: false, error: 'Request cancelled', cancelled: true, durationMs: 1 },
    });
    expect(addHistoryItem).not.toHaveBeenCalled();
  });

  it('leaves oversized arguments out but keeps the operation', () => {
    addMcpCallToHistory(call('tools/call:upload', { blob: 'z'.repeat(HISTORY_MCP_PARAMS_LIMIT) }));
    const [saved] = stored() ?? [];
    expect(saved && parseMcpOperation(saved)).toEqual({ kind: 'tool', name: 'upload' });
  });
});
