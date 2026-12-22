import { beforeEach, expect, it } from 'vitest';
import type { McpCall } from '@/features/mcp/lib/mcpClient';
import { useConsoleStore } from '@/store/useConsoleStore';
import { mirrorMcpCallToConsole } from '../mcpConsoleMirror';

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
