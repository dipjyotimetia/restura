import { describe, expect, it, vi } from 'vitest';

const executeProxiedRequestMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedRequest: (...args: unknown[]) => executeProxiedRequestMock(...args),
}));

import type { McpRequest, Request } from '@/types';
import type { McpClient } from '../mcpClient';
import type { McpLiveCall } from '../mcpLiveCall';
import {
  disposeMcpClientPool,
  injectMcpVariables,
  MCP_LIVE_CALL_OPTION,
  type McpRunJsonRpc,
  runMcpRequest,
} from '../mcpRunRequest';

const req = (extra: Partial<McpRequest> = {}): McpRequest => ({
  id: 'm',
  name: 'M',
  type: 'mcp',
  url: 'https://{{h}}/mcp',
  transport: 'streamable-http',
  headers: [
    { id: '1', key: 'X-{{k}}', value: '{{v}}', enabled: true },
    { id: '2', key: 'X-Off', value: 'x', enabled: false },
  ],
  auth: { type: 'none' },
  defaultMethod: '{{method}}',
  defaultParams: '{"name":"{{tool}}"}',
  ...extra,
});

const ctx = (extra: Record<string, unknown> = {}) => ({
  signal: new AbortController().signal,
  variables: { h: 'host', k: 'Key', v: 'val', method: 'tools/call', tool: 'echo' },
  ...extra,
});

describe('injectMcpVariables', () => {
  it('resolves url, headers, method and params; leaves other request types alone', () => {
    const out = injectMcpVariables(req(), ctx().variables) as McpRequest;
    expect(out.url).toBe('https://host/mcp');
    expect(out.headers[0]).toMatchObject({ key: 'X-Key', value: 'val' });
    expect(out.defaultMethod).toBe('tools/call');
    expect(out.defaultParams).toBe('{"name":"echo"}');
    const http = { type: 'http' } as Request;
    expect(injectMcpVariables(http, {})).toBe(http);
  });
});

describe('runMcpRequest', () => {
  it('runs without a pool (no cacheKey) and reports script results', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: { a: 1 } });
    const onScriptResult = vi.fn();
    const response = await runMcpRequest(
      req({
        testScript: "rs.test('ok', () => rs.expect(rs.response.json().result.a).to.equal(1));",
      }),
      { ...ctx(), onScriptResult },
      runJsonRpc
    );
    const [sent, , opts] = runJsonRpc.mock.calls[0]!;
    expect((sent as McpRequest).url).toBe('https://host/mcp');
    expect(opts).toEqual({ method: 'tools/call', params: { name: 'echo' } });
    expect(response).toMatchObject({ status: 200, mcpOutcome: 'result' });
    expect(onScriptResult.mock.calls[0]![0].test.tests).toEqual([
      expect.objectContaining({ name: 'ok', passed: true }),
    ]);
  });

  it('keys pooled sessions by resolved url + transport + enabled headers', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    const pool = new Map<string, Promise<McpClient>>();
    await runMcpRequest(req(), ctx({ protocolOptions: { mcpClientPool: pool } }), runJsonRpc);
    const opts = runJsonRpc.mock.calls[0]![2];
    expect(opts.clientPool).toBe(pool);
    expect(opts.cacheKey).toContain('https://host/mcp');
    expect(opts.cacheKey).toContain('x-key');
    expect(opts.cacheKey).not.toContain('x-off');
  });

  it('resolves {{vars}} in Bearer auth (one auth path) and keys the session by it', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    const pool = new Map<string, Promise<McpClient>>();
    await runMcpRequest(
      req({ auth: { type: 'bearer', bearer: { token: 'tok-{{v}}' } } as McpRequest['auth'] }),
      ctx({ protocolOptions: { mcpClientPool: pool } }),
      runJsonRpc
    );
    const [sent, , opts] = runJsonRpc.mock.calls[0]!;
    // The resolved auth rides the request; runJsonRpc applies it through
    // buildMcpConnectAuth (no pre-folded header to be overwritten).
    expect((sent as McpRequest).auth).toEqual({ type: 'bearer', bearer: { token: 'tok-val' } });
    expect((sent as McpRequest).headers.some((h) => h.key === 'Authorization')).toBe(false);
    expect(opts.cacheKey).toContain('authorization');
    expect(opts.cacheKey).toContain('Bearer tok-val');
  });

  it('evicts and disconnects a pooled client after a transport failure, not a replacement', async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const broken = Promise.resolve({ disconnect } as unknown as McpClient);
    const pool = new Map<string, Promise<McpClient>>();
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockImplementation(async (_r, _c, o) => {
      pool.set(o.cacheKey as string, broken);
      return { ok: false, error: 'Not connected' };
    });
    await expect(
      runMcpRequest(req(), ctx({ protocolOptions: { mcpClientPool: pool } }), runJsonRpc)
    ).rejects.toThrow('Not connected');
    expect(pool.size).toBe(0);
    await broken;
    expect(disconnect).toHaveBeenCalledTimes(1);

    // A replacement installed under the same key must survive.
    const replacement = Promise.resolve({ disconnect: vi.fn() } as unknown as McpClient);
    runJsonRpc.mockImplementation(async (_r, _c, o) => {
      pool.set(o.cacheKey as string, broken);
      queueMicrotask(() => pool.set(o.cacheKey as string, replacement));
      return { ok: false, error: 'Not connected' };
    });
    await expect(
      runMcpRequest(req(), ctx({ protocolOptions: { mcpClientPool: pool } }), runJsonRpc)
    ).rejects.toThrow();
    expect([...pool.values()]).toEqual([replacement]);
  });

  it('rejects non-MCP requests and already-aborted runs', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>();
    await expect(runMcpRequest({ type: 'http' } as Request, ctx(), runJsonRpc)).rejects.toThrow(
      /cannot run http/
    );
    const aborted = new AbortController();
    aborted.abort();
    await expect(runMcpRequest(req(), ctx({ signal: aborted.signal }), runJsonRpc)).rejects.toThrow(
      /aborted/i
    );
    expect(runJsonRpc).not.toHaveBeenCalled();
  });

  it('throws on a transport failure and still reports the pre-request script', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: false, error: 'refused' });
    const onScriptResult = vi.fn();
    await expect(
      runMcpRequest(
        req({ preRequestScript: "rs.variables.set('tool', 'add');" }),
        { ...ctx(), onScriptResult },
        runJsonRpc
      )
    ).rejects.toThrow('refused');
    expect(runJsonRpc.mock.calls[0]![2].params).toEqual({ name: 'add' });
    expect(onScriptResult.mock.calls[0]![0].preRequest).toBeDefined();
  });
});

describe('disposeMcpClientPool', () => {
  it('disconnects every resolved client, tolerates failed inits, and clears the pool', async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const failed = Promise.reject(new Error('init failed'));
    failed.catch(() => undefined);
    const pool = new Map<string, Promise<McpClient>>([
      ['a', Promise.resolve({ disconnect } as unknown as McpClient)],
      ['b', failed],
    ]);
    await disposeMcpClientPool(pool);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(pool.size).toBe(0);
  });

  it('does not hang the run on a connect / disconnect that never settles', async () => {
    const pool = new Map<string, Promise<McpClient>>([
      ['stuck-connect', new Promise<McpClient>(() => {})],
      [
        'stuck-disconnect',
        Promise.resolve({ disconnect: () => new Promise(() => {}) } as unknown as McpClient),
      ],
    ]);
    const started = Date.now();
    await disposeMcpClientPool(pool, 20);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(pool.size).toBe(0);
  });
});

describe('runMcpRequest — abort (pooled calls)', () => {
  it('rejects with AbortError as soon as the run is stopped, even while the call is pending', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = runMcpRequest(
      req(),
      ctx({
        signal: controller.signal,
        protocolOptions: { mcpClientPool: new Map<string, Promise<McpClient>>() },
      }),
      runJsonRpc
    );
    await vi.waitFor(() => expect(runJsonRpc).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('passes a settled call through unchanged (errors included)', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockRejectedValue(new Error('kaboom'));
    await expect(runMcpRequest(req(), ctx(), runJsonRpc)).rejects.toThrow('kaboom');
  });
});

describe('runMcpRequest — pm.execution.skipRequest()', () => {
  const skipping = () =>
    req({
      preRequestScript: 'pm.execution.skipRequest();',
      testScript: "rs.test('never', () => {});",
    });

  it('sends nothing and runs no test script when the run opts in', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    const onScriptResult = vi.fn();
    await runMcpRequest(
      skipping(),
      { ...ctx({ protocolOptions: { honorSkipRequest: true } }), onScriptResult },
      runJsonRpc
    );
    expect(runJsonRpc).not.toHaveBeenCalled();
    const reported = onScriptResult.mock.calls[0]![0];
    expect(reported.test).toBeUndefined();
    expect(reported.preRequest.execution.skipRequested).toBe(true);
  });

  it('still sends by default', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    await runMcpRequest(skipping(), ctx(), runJsonRpc);
    expect(runJsonRpc).toHaveBeenCalledTimes(1);
  });
});

describe('runMcpRequest — script host (same renderer host as gRPC)', () => {
  it('rs.sendRequest never resolves a secret variable', async () => {
    executeProxiedRequestMock.mockReset();
    executeProxiedRequestMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: '{}',
      size: 2,
    });
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    await runMcpRequest(
      req({ preRequestScript: "rs.sendRequest('https://auth.test/{{sec}}', () => {});" }),
      {
        ...ctx(),
        variables: { ...ctx().variables, sec: 'PLAINTEXT' },
        secretNames: ['sec'],
        onScriptResult: vi.fn(),
      },
      runJsonRpc
    ).catch(() => undefined);
    expect(JSON.stringify(executeProxiedRequestMock.mock.calls)).not.toContain('PLAINTEXT');
  });

  it('rs.sendRequest in a pre-request script reaches the host', async () => {
    executeProxiedRequestMock.mockReset();
    executeProxiedRequestMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: '{"token":"t"}',
      size: 13,
    });
    const runJsonRpc = vi.fn<McpRunJsonRpc>().mockResolvedValue({ ok: true, result: {} });
    const onScriptResult = vi.fn();
    await runMcpRequest(
      req({
        preRequestScript:
          "rs.sendRequest('https://auth.test/token', (err, res) => rs.variables.set('code', String(res.code)));",
      }),
      { ...ctx(), onScriptResult },
      runJsonRpc
    );
    expect(executeProxiedRequestMock).toHaveBeenCalledTimes(1);
    expect(executeProxiedRequestMock.mock.calls[0]![0]).toMatchObject({
      url: 'https://auth.test/token',
    });
    const pre = onScriptResult.mock.calls[0]![0].preRequest;
    expect(pre.errors).toEqual([]);
    expect(pre.variables.code).toBe('200');
  });
});

describe('runMcpRequest with a live call (the MCP tab, #899)', () => {
  it('calls over the live session, not runJsonRpc, and runs both scripts', async () => {
    const runJsonRpc = vi.fn<McpRunJsonRpc>();
    const live = vi.fn<McpLiveCall>().mockResolvedValue({ ok: true, result: { content: [] } });
    const onScriptResult = vi.fn();
    const response = await runMcpRequest(
      req({
        // The tab owns its stdio session; the runner's stdio refusal is for pooled runs.
        transport: 'stdio',
        preRequestScript: "rs.variables.set('tool', 'echo');",
        testScript:
          "rs.test('result', () => rs.expect(rs.response.json().result).to.be.an('object'));",
      }),
      { ...ctx(), onScriptResult, protocolOptions: { [MCP_LIVE_CALL_OPTION]: live } },
      runJsonRpc
    );
    expect(live).toHaveBeenCalledOnce();
    expect(runJsonRpc).not.toHaveBeenCalled();
    expect(response).toMatchObject({ status: 200, mcpOutcome: 'result' });
    const result = onScriptResult.mock.calls[0]![0];
    expect(result.preRequest).toBeDefined();
    expect(result.test.tests).toEqual([expect.objectContaining({ name: 'result', passed: true })]);
  });

  it('runs the test script on a JSON-RPC error from the live call', async () => {
    const live = vi.fn<McpLiveCall>().mockResolvedValue({
      ok: false,
      error: 'bad',
      jsonRpcError: { code: -32602, message: 'bad params' },
    });
    const onScriptResult = vi.fn();
    const response = await runMcpRequest(
      req({
        testScript:
          "rs.test('err', () => rs.expect(rs.response.json().error.code).to.equal(-32602));",
      }),
      { ...ctx(), onScriptResult, protocolOptions: { [MCP_LIVE_CALL_OPTION]: live } },
      vi.fn<McpRunJsonRpc>()
    );
    expect(response.mcpOutcome).toBe('jsonrpc-error');
    expect(onScriptResult.mock.calls[0]![0].test.tests[0]).toMatchObject({ passed: true });
  });

  it('throws when the live call fails in transport, reporting the pre-request script', async () => {
    const live = vi.fn<McpLiveCall>().mockResolvedValue({ ok: false, error: 'Not connected' });
    const onScriptResult = vi.fn();
    await expect(
      runMcpRequest(
        req({ preRequestScript: "rs.variables.set('a', '1');" }),
        { ...ctx(), onScriptResult, protocolOptions: { [MCP_LIVE_CALL_OPTION]: live } },
        vi.fn<McpRunJsonRpc>()
      )
    ).rejects.toThrow('Not connected');
    expect(onScriptResult.mock.calls[0]![0].preRequest).toBeDefined();
  });
});
