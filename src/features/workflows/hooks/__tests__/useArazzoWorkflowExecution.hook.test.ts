import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunContext } from '@/features/registry/types';
import { useConsoleStore } from '@/store/useConsoleStore';
import type { Response as ApiResponse } from '@/types';
import type { ArazzoDesktopTransport } from '../../lib/arazzoDesktopTransport';
import { parseArazzoImport } from '../../lib/arazzoIO';
import {
  ARAZZO_MESSAGE_STEPS_UNAVAILABLE,
  createRendererArazzoDispatcher,
  useArazzoWorkflowExecution,
} from '../useArazzoWorkflowExecution';

const env = vi.hoisted(() => ({
  messageSteps: false,
  electron: null as unknown,
  protocol: undefined as undefined | { runRequest: ReturnType<typeof vi.fn> },
  transport: {
    send: vi.fn(async () => undefined),
    subscribe: vi.fn(),
    dispose: vi.fn(async () => undefined),
  },
  createTransport: vi.fn(),
}));

vi.mock('@/features/registry/registry', () => ({
  protocolRegistry: { get: () => env.protocol },
}));
vi.mock('@/lib/shared/capabilityHere', () => ({ hasCapability: () => env.messageSteps }));
vi.mock('@/lib/shared/platform', async (original) => ({
  ...(await original<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: () => env.electron,
}));
vi.mock('@/features/workflows/lib/arazzoDesktopTransport', () => ({
  createArazzoDesktopTransport: (...args: unknown[]) => {
    env.createTransport(...args);
    return env.transport;
  },
}));

const ARAZZO = `arazzo: 1.1.0
info: { title: Mini, version: 1.0.0 }
sourceDescriptions:
  - name: api
    url: ./api.openapi.yaml
    type: openapi
workflows:
  - workflowId: ping
    steps:
      - stepId: get
        operationId: getPing
        successCriteria:
          - condition: $statusCode == 200
  - workflowId: pong
    steps:
      - stepId: get
        operationId: getPing
`;
const OPENAPI = `openapi: 3.0.3
info: { title: api, version: '1' }
servers:
  - url: https://api.test
paths:
  /ping:
    get:
      operationId: getPing
      responses:
        '200': { description: ok }
`;

function stored() {
  const imported = parseArazzoImport(
    [
      { name: 'mini.arazzo.yaml', text: ARAZZO },
      { name: 'api.openapi.yaml', text: OPENAPI },
    ],
    'c'
  );
  if (!imported.ok) throw new Error(imported.error);
  return imported.stored;
}

const ok = { status: 200, headers: {}, body: 'pong' } as unknown as ApiResponse;

beforeEach(() => {
  env.messageSteps = false;
  env.electron = null;
  env.protocol = undefined;
  env.createTransport.mockClear();
  env.transport.dispose.mockClear();
});

describe('useArazzoWorkflowExecution', () => {
  it('runs a workflow, applies server overrides and exposes the result', async () => {
    const runHttp = vi.fn(async () => ok);
    const { result } = renderHook(() => useArazzoWorkflowExecution(runHttp, () => undefined));
    let execution: unknown;
    await act(async () => {
      execution = await result.current.run({
        stored: stored(),
        workflowId: 'ping',
        inputs: {},
        serverOverrides: { api: 'https://staging.test' },
      });
    });
    expect(runHttp).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', url: 'https://staging.test/ping' }),
      expect.any(AbortSignal),
      { runId: expect.any(String), scopeName: 'ping' }
    );
    expect(result.current.result).toBe(execution);
    expect(result.current.result?.status).toBe('success');
    expect(result.current.isRunning).toBe(false);
  });

  it('keeps only the latest run when a second one starts, and stop() aborts it', async () => {
    const pending: ((value: typeof ok) => void)[] = [];
    const runHttp = vi.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<typeof ok>((resolve, reject) => {
          pending.push(resolve);
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const { result } = renderHook(() => useArazzoWorkflowExecution(runHttp, () => undefined));
    const doc = stored();
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.run({ stored: doc, workflowId: 'ping', inputs: {} });
    });
    await waitFor(() => expect(result.current.isRunning).toBe(true));
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      second = result.current.run({ stored: doc, workflowId: 'pong', inputs: {} });
    });
    await act(async () => {
      await first;
    });
    // The superseded run neither publishes its result nor ends the running state.
    expect(result.current.result).toBeNull();
    expect(result.current.isRunning).toBe(true);

    act(() => result.current.stop());
    await act(async () => {
      await second;
    });
    expect(result.current.isRunning).toBe(false);
    expect(result.current.result).toMatchObject({ workflowId: 'pong', status: 'stopped' });
  });

  it('stops the run when the dialog that shows it goes away', async () => {
    let signal: AbortSignal | undefined;
    const runHttp = vi.fn((_request: unknown, given: AbortSignal) => {
      signal = given;
      return new Promise<typeof ok>((_resolve, reject) => {
        given.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });
    const { result, unmount } = renderHook(() =>
      useArazzoWorkflowExecution(runHttp, () => undefined)
    );
    let run: Promise<unknown> = Promise.resolve();
    act(() => {
      run = result.current.run({ stored: stored(), workflowId: 'ping', inputs: {} });
    });
    await waitFor(() => expect(runHttp).toHaveBeenCalled());
    unmount();
    expect(signal?.aborted).toBe(true);
    await expect(run).resolves.toMatchObject({ status: 'stopped' });
  });

  it('sends HTTP through the registry by default and fails when the adapter is missing', async () => {
    const sent = { url: 'https://api.test/ping', headers: { accept: '*/*' } };
    const runRequest = vi.fn(async (_request: unknown, ctx: RunContext) => {
      ctx.onRequestSent?.(sent);
      return { ...ok, statusText: 'OK', size: 4 };
    });
    env.protocol = { runRequest };
    useConsoleStore.setState({ entries: [] });
    const { result } = renderHook(() => useArazzoWorkflowExecution());
    await act(async () => {
      await result.current.run({ stored: stored(), workflowId: 'ping', inputs: {} });
    });
    expect(runRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://api.test/ping' }),
      expect.objectContaining({ variables: {} })
    );
    expect(result.current.result?.status).toBe('success');
    expect(useConsoleStore.getState().entries).toEqual([
      expect.objectContaining({ runLabel: 'ping', runId: expect.any(String) }),
    ]);

    env.protocol = undefined;
    await act(async () => {
      await result.current.run({ stored: stored(), workflowId: 'ping', inputs: {} });
    });
    expect(result.current.result).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('HTTP protocol adapter is unavailable.'),
    });
  });

  it('opens a desktop message transport only with the capability and an Electron bridge', async () => {
    const runHttp = vi.fn(async () => ok);
    const { result } = renderHook(() => useArazzoWorkflowExecution(runHttp));
    const run = () =>
      act(async () => {
        await result.current.run({ stored: stored(), workflowId: 'ping', inputs: {} });
      });

    await run();
    env.messageSteps = true;
    await run();
    expect(env.createTransport).not.toHaveBeenCalled();

    env.electron = { kafka: {}, mqtt: {}, sse: {} };
    await run();
    expect(env.createTransport).toHaveBeenCalledWith(
      env.electron,
      undefined,
      expect.objectContaining({ resolve: expect.any(Function), secrets: expect.any(Object) })
    );
    // The run's connections are closed when it ends.
    expect(env.transport.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('createRendererArazzoDispatcher', () => {
  const call = {
    workflowId: 'w',
    stepId: 's',
    url: 'https://api.test/x',
    headers: {},
    signal: new AbortController().signal,
  };

  it('rejects methods the HTTP adapter does not support', async () => {
    const runHttp = vi.fn();
    const dispatcher = createRendererArazzoDispatcher(runHttp);
    await expect(dispatcher.http({ ...call, method: 'TRACE' })).rejects.toThrow(
      'HTTP method TRACE is not supported.'
    );
    expect(runHttp).not.toHaveBeenCalled();
  });

  it('maps a response without headers and a failure without a body', async () => {
    const dispatcher = createRendererArazzoDispatcher(
      vi.fn().mockResolvedValueOnce({ status: 204, body: '' })
    );
    await expect(dispatcher.http({ ...call, method: 'DELETE' })).resolves.toEqual({
      statusCode: 204,
      headers: {},
      body: '',
    });
    const failing = createRendererArazzoDispatcher(
      vi.fn().mockResolvedValue({ status: 0, headers: {}, body: '' })
    );
    await expect(failing.http({ ...call, method: 'GET' })).rejects.toThrow('The request failed.');
  });

  it('hands message steps to the transport when there is one', async () => {
    const subscription = { next: vi.fn(), close: vi.fn() };
    const messages = {
      send: vi.fn(async () => undefined),
      subscribe: vi.fn(async () => subscription),
      dispose: vi.fn(async () => undefined),
    } as unknown as ArazzoDesktopTransport;
    const target = {
      kind: 'message' as const,
      source: 'events',
      action: 'send' as const,
      protocol: 'kafka' as const,
      serverUrl: 'kafka://h:9092',
      address: 'orders',
      requiresAuth: false,
    };
    const dispatcher = createRendererArazzoDispatcher(vi.fn(), messages);
    const signal = new AbortController().signal;
    await dispatcher.send(target, { headers: {}, payload: 1 }, signal);
    expect(messages.send).toHaveBeenCalledWith(target, { headers: {}, payload: 1 });
    await expect(dispatcher.subscribe(target, signal)).resolves.toBe(subscription);

    const web = createRendererArazzoDispatcher(vi.fn());
    await expect(web.send(target, { headers: {}, payload: 1 }, signal)).rejects.toThrow(
      ARAZZO_MESSAGE_STEPS_UNAVAILABLE
    );
  });
});
