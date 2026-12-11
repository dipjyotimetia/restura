import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpCall } from '@/features/mcp/lib/mcpClient';
import { MCP_LIVE_CALL_OPTION, type McpLiveCall } from '@/features/mcp/lib/mcpLiveCall';
import type { RegistryRunOptions } from '@/features/registry/useRequestRunner';
import type { McpRequest, Request } from '@/types';

const runMock = vi.hoisted(() =>
  vi.fn<(request: Request, protocolId: string, options?: RegistryRunOptions) => Promise<unknown>>()
);
vi.mock('@/features/registry/useRequestRunner', () => ({
  useRequestRunner: () => ({ run: runMock }),
}));

import { mcpHasScripts, useMcpScriptedCall } from '../useMcpScriptedCall';

const req = (extra: Partial<McpRequest> = {}): McpRequest => ({
  id: 'm',
  name: 'M',
  type: 'mcp',
  url: 'https://mcp.example.com/mcp',
  transport: 'streamable-http',
  headers: [],
  auth: { type: 'none' },
  defaultMethod: 'tools/call',
  defaultParams: JSON.stringify({ name: 'echo', arguments: { text: 'saved' } }),
  testScript: "rs.test('ok', () => {});",
  ...extra,
});

const okCall: McpCall = { ok: true, result: { content: [] }, durationMs: 4 };

/** The live call the hook handed to the runner on its last run. */
const liveFrom = (callIndex = 0): McpLiveCall => {
  const options = runMock.mock.calls[callIndex]?.[2];
  return options?.protocolOptions?.[MCP_LIVE_CALL_OPTION] as McpLiveCall;
};

/** A runner that makes the live call, as `runMcpRequest` does, and reports what it saw. */
function runnerThatCalls(seen: Array<Awaited<ReturnType<McpLiveCall>>>) {
  runMock.mockImplementation(async (_request, _protocolId, options) => {
    const live = options?.protocolOptions?.[MCP_LIVE_CALL_OPTION] as McpLiveCall;
    seen.push(await live());
    return {};
  });
}

function setup(request: McpRequest | null) {
  return renderHook(() => useMcpScriptedCall(request)).result.current;
}

describe('mcpHasScripts (#899)', () => {
  it('is true only for a non-blank pre-request or test script', () => {
    expect(mcpHasScripts({})).toBe(false);
    expect(mcpHasScripts({ preRequestScript: '  ', testScript: '\n' })).toBe(false);
    expect(mcpHasScripts({ preRequestScript: 'rs.log(1)' })).toBe(true);
    expect(mcpHasScripts({ testScript: 'rs.log(1)' })).toBe(true);
  });
});

describe('useMcpScriptedCall (#899)', () => {
  beforeEach(() => {
    runMock.mockReset();
  });

  it('calls directly, without the runner, when there is no request or no script', async () => {
    const invoke = vi.fn(async () => okCall);
    await expect(setup(null)({ kind: 'tool', name: 'echo' }, invoke)).resolves.toBe(okCall);
    await expect(
      setup(req({ testScript: '' }))({ kind: 'tool', name: 'echo' }, invoke)
    ).resolves.toBe(okCall);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('runs a scripted call through the runner with the saved arguments of the same tool', async () => {
    const seen: Array<Awaited<ReturnType<McpLiveCall>>> = [];
    runnerThatCalls(seen);
    const invoke = vi.fn(async () => okCall);

    const call = await setup(req())({ kind: 'tool', name: 'echo' }, invoke);

    expect(call).toBe(okCall);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ ok: true, result: { content: [] } }]);
    const [sent, protocolId] = runMock.mock.calls[0] ?? [];
    expect(protocolId).toBe('mcp');
    expect(JSON.parse((sent as McpRequest).defaultParams ?? '')).toEqual({
      name: 'echo',
      arguments: { text: 'saved' },
    });
  });

  it('uses the invoked operation when it differs from the saved one', async () => {
    runnerThatCalls([]);
    const invoke = vi.fn(async () => okCall);
    const call = setup(req());

    await call({ kind: 'tool', name: 'other', arguments: { n: 1 } }, invoke);
    await call({ kind: 'prompt', name: 'echo' }, invoke);
    await call({ kind: 'resource', uri: 'file:///a.txt' }, invoke);

    const sent = runMock.mock.calls.map(([request]) => request as McpRequest);
    expect(sent.map((r) => r.defaultMethod)).toEqual([
      'tools/call',
      'prompts/get',
      'resources/read',
    ]);
    expect(JSON.parse(sent[0]?.defaultParams ?? '')).toEqual({
      name: 'other',
      arguments: { n: 1 },
    });
    expect(JSON.parse(sent[1]?.defaultParams ?? '')).toEqual({ name: 'echo' });
    expect(JSON.parse(sent[2]?.defaultParams ?? '')).toEqual({ uri: 'file:///a.txt' });
  });

  it('reports a failed call to the scripts with its JSON-RPC error when it has one', async () => {
    const seen: Array<Awaited<ReturnType<McpLiveCall>>> = [];
    runnerThatCalls(seen);
    const jsonRpcError = { code: -32602, message: 'Invalid params' };
    const withRpc: McpCall = { ok: false, error: 'Invalid params', jsonRpcError, durationMs: 2 };
    const plain: McpCall = { ok: false, error: 'socket closed', durationMs: 1 };
    const call = setup(req());

    await expect(call({ kind: 'tool', name: 'echo' }, async () => withRpc)).resolves.toBe(withRpc);
    await expect(call({ kind: 'tool', name: 'echo' }, async () => plain)).resolves.toBe(plain);

    expect(seen).toEqual([
      { ok: false, error: 'Invalid params', jsonRpcError },
      { ok: false, error: 'socket closed' },
    ]);
    expect(seen[1]).not.toHaveProperty('jsonRpcError');
  });

  it('returns the call as it ended when the run fails after sending it', async () => {
    runMock.mockImplementation(async (_request, _protocolId, options) => {
      const live = options?.protocolOptions?.[MCP_LIVE_CALL_OPTION] as McpLiveCall;
      await live();
      throw new Error('Test script threw');
    });
    const invoke = vi.fn(async () => okCall);

    await expect(setup(req())({ kind: 'tool', name: 'echo' }, invoke)).resolves.toBe(okCall);
    expect(liveFrom()).toBeTypeOf('function');
  });

  it('reports a run that failed before sending, with the error message', async () => {
    runMock.mockRejectedValue(new Error('Variable {{token}} is not allowed here'));
    const invoke = vi.fn(async () => okCall);

    const call = await setup(req())({ kind: 'tool', name: 'echo' }, invoke);

    expect(invoke).not.toHaveBeenCalled();
    expect(call).toEqual({
      ok: false,
      error: 'Variable {{token}} is not allowed here',
      durationMs: expect.any(Number),
    });
    expect(call).not.toHaveProperty('cancelled');
  });

  it('marks a run cancelled before sending as cancelled', async () => {
    runMock.mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));

    const call = await setup(req())({ kind: 'tool', name: 'echo' }, async () => okCall);

    expect(call).toMatchObject({
      ok: false,
      // jsdom's DOMException is not an Error, so the name may lead the text.
      error: expect.stringContaining('The operation was aborted.'),
      cancelled: true,
    });
  });

  it('does not treat other DOMExceptions or non-Error throws as cancellation', async () => {
    const call = setup(req());

    runMock.mockRejectedValueOnce(new DOMException('Bad state', 'InvalidStateError'));
    const domFailure = await call({ kind: 'tool', name: 'echo' }, async () => okCall);
    expect(domFailure).toMatchObject({ ok: false, error: expect.stringContaining('Bad state') });
    expect(domFailure).not.toHaveProperty('cancelled');

    runMock.mockRejectedValueOnce('runner gone');
    const stringFailure = await call({ kind: 'tool', name: 'echo' }, async () => okCall);
    expect(stringFailure).toMatchObject({ ok: false, error: 'runner gone' });
    expect(stringFailure).not.toHaveProperty('cancelled');
  });

  it('reports a call that was never sent when the run ends without making it', async () => {
    runMock.mockResolvedValue({});
    const invoke = vi.fn(async () => okCall);

    await expect(setup(req())({ kind: 'tool', name: 'echo' }, invoke)).resolves.toEqual({
      ok: false,
      error: 'The call was not sent',
      durationMs: 0,
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
