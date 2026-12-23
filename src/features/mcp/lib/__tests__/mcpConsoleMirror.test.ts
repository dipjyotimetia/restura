import { beforeEach, expect, it } from 'vitest';
import type { McpCall } from '@/features/mcp/lib/mcpClient';
import { type ConsoleLog, type ConsoleTest, useConsoleStore } from '@/store/useConsoleStore';
import type { Response as ApiResponse, McpRequest } from '@/types';
import {
  announceMcpToolResult,
  mirrorMcpCallToConsole,
  mirrorMcpRunToConsole,
} from '../mcpConsoleMirror';

beforeEach(() => useConsoleStore.setState({ entries: [], captureEnabled: true }));

const statusOf = (result: Partial<McpCall>) => {
  mirrorMcpCallToConsole({
    method: 'tools/call',
    params: { name: 'add' },
    result: { durationMs: 3, ...result } as McpCall,
    consoleUrl: 'http://localhost/mcp',
    requestId: 'r',
    request: { url: 'http://localhost/mcp', transport: 'streamable-http', headers: [] },
  });
  const { status, statusText } = useConsoleStore.getState().entries[0]!.response;
  return [status, statusText];
};

it.each([
  [{ ok: true, result: { content: [] } }, [200, 'OK']],
  [{ ok: true, result: { content: [], isError: true } }, [0, 'Tool error']],
  [{ ok: false, error: 'boom' }, [0, 'boom']],
  [{ ok: false, cancelled: true, error: 'x' }, [0, 'Cancelled']],
])('records %o', (result, expected) => {
  expect(statusOf(result as Partial<McpCall>)).toEqual(expected);
});

it('names a failure without a message', () => {
  expect(statusOf({ ok: false })).toEqual([0, 'Error']);
});

const fromRun = (
  request: Partial<McpRequest>,
  response: Partial<ApiResponse> = {},
  logs: ConsoleLog[] = [],
  tests: ConsoleTest[] = []
) => {
  mirrorMcpRunToConsole(
    { url: 'http://{{host}}/mcp', transport: 'streamable-http', headers: [], ...request } as never,
    { status: 200, statusText: 'OK', headers: {}, body: '{}', time: 1, ...response } as never,
    logs,
    { tags: { runId: 'run', runLabel: 'Smoke', iteration: 0 }, tests }
  );
  return useConsoleStore.getState().entries[0]!;
};

it('records a saved call of a collection run with its scripts and tests', () => {
  const logs = [{ type: 'log' as const, message: 'hi', timestamp: 1 }];
  const tests = [{ name: 'ok', passed: true }];
  const entry = fromRun(
    { defaultMethod: ' tools/list ', defaultParams: '{"a":1}' },
    {},
    logs,
    tests
  );
  expect(entry).toMatchObject({
    runId: 'run',
    scriptLogs: logs,
    tests,
    request: { method: 'tools/list', body: '{"a":1}' },
    response: { status: 200 },
    nativeDraft: { kind: 'mcp', method: 'tools/list', params: '{"a":1}' },
  });
});

it('gives a run without a saved method a draft without one', () => {
  const entry = fromRun({});
  expect(entry.request).toMatchObject({ method: 'MCP' });
  expect(entry.request.body).toBeUndefined();
  expect(entry.nativeDraft).not.toHaveProperty('method');
});

it('shows a call that failed inside the envelope as failed', () => {
  expect(fromRun({}, { mcpOutcome: 'result' }).response.status).toBe(200);
  expect(fromRun({}, { mcpOutcome: 'tool-error' }).response.status).toBe(0);
});

it('announces how a tool call ended', () => {
  const said: string[] = [];
  const announcer = {
    announceStatus: (text: string) => said.push(text),
    announceError: (text: string) => said.push(text),
    announceSuccess: (text: string) => said.push(text),
  };
  const call = (result: Partial<McpCall>) =>
    announceMcpToolResult(announcer, 'add', { durationMs: 2.6, ...result } as McpCall);
  call({ ok: true, result: {} });
  call({ ok: true, result: { isError: true } });
  call({ ok: false, error: 'boom' });
  call({ ok: false, cancelled: true });
  announceMcpToolResult(null, 'add', { ok: true } as McpCall);
  expect(said).toEqual([
    'Tool add finished in 3 ms',
    'Tool add returned an error',
    'Tool add failed: boom',
    'Tool add cancelled',
  ]);
});
