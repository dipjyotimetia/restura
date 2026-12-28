import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, Environment, HttpRequest, Response } from '@/types';
import type {
  CollectionRunResult,
  RequestCompleteInfo,
  RunProgress,
} from '../../lib/collectionRunner';

const mocks = vi.hoisted(() => ({
  addConsoleEntry: vi.fn(),
  addRun: vi.fn(),
  environments: [] as Environment[],
  runCollection: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../lib/collectionRunner', () => ({
  runCollection: mocks.runCollection,
}));
vi.mock('@/store/useCollectionRunStore', () => ({
  useCollectionRunStore: { getState: () => ({ addRun: mocks.addRun }) },
}));
vi.mock('@/store/useConsoleStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/useConsoleStore')>()),
  useConsoleStore: { getState: () => ({ addEntry: mocks.addConsoleEntry }) },
}));
vi.mock('@/store/useEnvironmentStore', () => ({
  useEnvironmentStore: { getState: () => ({ environments: mocks.environments }) },
}));
vi.mock('@/store/useGlobalsStore', () => ({
  useGlobalsStore: { getState: () => ({ vars: {} }) },
}));
vi.mock('sonner', () => ({
  toast: { error: mocks.toastError },
}));

import { buildBaseVars } from '../../lib/runVariables';
import { type StartRunArgs, useCollectionRun } from '../useCollectionRun';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const collection: Collection = { id: 'collection', name: 'Collection', items: [] };

function startArgs(): StartRunArgs {
  return {
    collection,
    scopeName: collection.name,
    runnables: [],
    environmentId: 'none',
    iterations: 1,
    dataRows: [],
    delayMs: 0,
    stopOnFailure: false,
    retention: 'metadata',
  };
}

function runResult(outcome: CollectionRunResult['outcome']): CollectionRunResult {
  return {
    id: 'run',
    collectionId: collection.id,
    collectionName: collection.name,
    scopeName: collection.name,
    startedAt: 1,
    durationMs: 2,
    iterations: 1,
    dataRows: 0,
    outcome,
    requests: [],
    summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
  };
}

function progress(done: boolean): RunProgress {
  return { completed: 0, total: 0, results: [], done };
}

function requestCompleteInfo(): RequestCompleteInfo {
  const request: HttpRequest = {
    id: 'request',
    name: 'Request',
    type: 'http',
    method: 'GET',
    url: 'https://example.test',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
  const response: Response = {
    id: 'response',
    requestId: request.id,
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '',
    size: 0,
    time: 1,
    timestamp: 1,
  };
  return {
    result: {
      itemId: request.id,
      itemName: request.name,
      protocol: request.type,
      iteration: 0,
      status: 'success',
      assertions: [],
    },
    request,
    response,
    runId: 'run',
    scopeName: collection.name,
  };
}

beforeEach(() => {
  mocks.addConsoleEntry.mockReset();
  mocks.addRun.mockReset();
  mocks.runCollection.mockReset();
  mocks.toastError.mockReset();
});

describe('buildBaseVars', () => {
  it('layers globals, enabled environment values, then collection values', () => {
    const environment: Environment = {
      id: 'env',
      name: 'Environment',
      variables: [
        { id: 'e1', key: 'shared', value: 'environment', enabled: true },
        { id: 'e2', key: 'environmentOnly', value: 'yes', enabled: true },
        { id: 'e3', key: 'disabled', value: 'hidden', enabled: false },
      ],
    };
    const collection: Collection = {
      id: 'collection',
      name: 'Collection',
      items: [],
      variables: [
        { id: 'c1', key: 'shared', value: 'collection', enabled: true },
        { id: 'c2', key: 'collectionOnly', value: 'yes', enabled: true },
      ],
    };

    expect(buildBaseVars({ shared: 'global', globalOnly: 'yes' }, environment, collection)).toEqual(
      {
        shared: 'collection',
        globalOnly: 'yes',
        environmentOnly: 'yes',
        collectionOnly: 'yes',
      }
    );
  });

  it('layers a selected sub-environment over its base before collection values', () => {
    const base: Environment = {
      id: 'base',
      name: 'Base',
      variables: [{ id: 'base-v', key: 'host', value: 'base', enabled: true }],
    };
    const sub: Environment = {
      id: 'sub',
      name: 'Production',
      parentId: 'base',
      variables: [{ id: 'sub-v', key: 'host', value: 'sub', enabled: true }],
    };
    expect(
      buildBaseVars({ host: 'global' }, [base, sub], { id: 'c', name: 'C', items: [] })
    ).toEqual({
      host: 'sub',
    });
  });
});

describe('useCollectionRun lifecycle', () => {
  it('names the secret variables of the selected environment chain', () => {
    mocks.environments = [
      {
        id: 'base',
        name: 'Base',
        variables: [{ id: 'b', key: 'baseSecret', value: 'x', secret: true, enabled: true }],
      },
      {
        id: 'sub',
        name: 'Sub',
        parentId: 'base',
        variables: [
          { id: 's', key: 'subSecret', value: 'y', secret: true, enabled: true },
          { id: 'p', key: 'plain', value: 'z', enabled: true },
        ],
      },
    ];
    mocks.runCollection.mockReturnValue(deferred<CollectionRunResult>().promise);
    const { result, unmount } = renderHook(() => useCollectionRun());
    act(() => result.current.start({ ...startArgs(), environmentId: 'sub' }));
    expect(mocks.runCollection.mock.calls[0]?.[0].secretNames).toEqual(['baseSecret', 'subSecret']);
    unmount();
    mocks.environments = [];
  });

  it('shows a held-back progress update once the 100 ms window is over', async () => {
    let report: ((p: RunProgress) => void) | undefined;
    mocks.runCollection.mockImplementation((_options, onProgress) => {
      report = onProgress;
      return new Promise(() => {});
    });
    const { result } = renderHook(() => useCollectionRun());
    act(() => result.current.start(startArgs()));
    const progress = (itemName: string): RunProgress => ({
      completed: 0,
      total: 2,
      current: { itemName, iteration: 0 },
      results: [],
      done: false,
    });
    act(() => {
      report?.(progress('first'));
      report?.(progress('second, slow'));
    });
    expect(result.current.progress?.current?.itemName).toBe('first');
    await waitFor(() => expect(result.current.progress?.current?.itemName).toBe('second, slow'));
  });

  it('aborts an active run on unmount and rejects all late successful publications', async () => {
    const pending = deferred<CollectionRunResult>();
    let signal: AbortSignal | undefined;
    let onProgress: ((value: RunProgress) => void) | undefined;
    let onRequestComplete: ((value: RequestCompleteInfo) => void) | undefined;
    mocks.runCollection.mockImplementation(
      (
        _options: unknown,
        progressCallback: (value: RunProgress) => void,
        runSignal: AbortSignal,
        completeCallback: (value: RequestCompleteInfo) => void
      ) => {
        signal = runSignal;
        onProgress = progressCallback;
        onRequestComplete = completeCallback;
        return pending.promise;
      }
    );
    const { result, unmount } = renderHook(() => useCollectionRun());

    act(() => result.current.start(startArgs()));
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);

    await act(async () => {
      onProgress?.(progress(true));
      onRequestComplete?.(requestCompleteInfo());
      pending.resolve(runResult('aborted'));
      await pending.promise;
      await Promise.resolve();
    });

    expect(mocks.addConsoleEntry).not.toHaveBeenCalled();
    expect(mocks.addRun).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('persists a partial run that settles after "Stop and close" unmounted the dialog', async () => {
    const pending = deferred<CollectionRunResult>();
    mocks.runCollection.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useCollectionRun());

    act(() => {
      result.current.start(startArgs());
      result.current.stop();
    });
    unmount();

    const partial = {
      ...runResult('aborted'),
      requests: [{} as CollectionRunResult['requests'][number]],
    };
    await act(async () => {
      pending.resolve(partial);
      await pending.promise;
      await Promise.resolve();
    });

    expect(mocks.addRun).toHaveBeenCalledWith(partial);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('does not surface a late runner rejection after unmount', async () => {
    const pending = deferred<CollectionRunResult>();
    mocks.runCollection.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => useCollectionRun());

    act(() => result.current.start(startArgs()));
    unmount();
    await act(async () => {
      pending.reject(new Error('too late'));
      await pending.promise.catch(() => undefined);
      await Promise.resolve();
    });

    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('keeps explicit stop results and completion state', async () => {
    const pending = deferred<CollectionRunResult>();
    let signal: AbortSignal | undefined;
    let onProgress: ((value: RunProgress) => void) | undefined;
    mocks.runCollection.mockImplementation(
      (
        _options: unknown,
        progressCallback: (value: RunProgress) => void,
        runSignal: AbortSignal
      ) => {
        signal = runSignal;
        onProgress = progressCallback;
        return pending.promise;
      }
    );
    const { result } = renderHook(() => useCollectionRun());

    act(() => {
      result.current.start(startArgs());
      result.current.stop();
    });
    expect(signal?.aborted).toBe(true);

    const aborted = runResult('aborted');
    await act(async () => {
      onProgress?.(progress(true));
      pending.resolve(aborted);
      await pending.promise;
    });

    expect(result.current.running).toBe(false);
    expect(result.current.progress).toEqual(progress(true));
    expect(mocks.addRun).toHaveBeenCalledWith(aborted);
  });

  describe('console entries', () => {
    const record = (info: Partial<RequestCompleteInfo>) => {
      mocks.runCollection.mockReturnValue(deferred<CollectionRunResult>().promise);
      const { result, unmount } = renderHook(() => useCollectionRun());
      act(() => result.current.start(startArgs()));
      const { response, ...base } = requestCompleteInfo();
      mocks.runCollection.mock.calls[0]?.[3]({
        ...base,
        ...(info.failure ? {} : { response }),
        ...info,
      });
      unmount();
      return mocks.addConsoleEntry.mock.calls[0]?.[0];
    };

    it('records the URL and headers that were sent', () => {
      const entry = record({
        sent: { url: 'https://api.test/users', headers: { Authorization: '[REDACTED]' } },
      });
      expect(entry).toMatchObject({
        runId: 'run',
        resolvedUrl: 'https://api.test/users',
        request: { headers: { Authorization: '[REDACTED]', Host: 'api.test' } },
      });
    });

    it('records a request that failed before a response, but not a stopped one', () => {
      const result = {
        ...requestCompleteInfo().result,
        status: 'failed' as const,
        error: 'Bad URL',
      };
      expect(record({ result, failure: new Error('Bad URL') })).toMatchObject({
        response: { status: 0, body: 'Bad URL' },
      });
      mocks.addConsoleEntry.mockReset();
      mocks.runCollection.mockReset();
      expect(
        record({ failure: Object.assign(new Error('Aborted'), { name: 'AbortError' }) })
      ).toBeUndefined();
    });

    it('records a gRPC call that never got an answer as failed, not as status 0 (OK)', () => {
      const request = {
        id: 'g',
        name: 'G',
        auth: { type: 'none' as const },
        type: 'grpc' as const,
        methodType: 'unary' as const,
        url: 'http://grpc.test',
        service: 'greet.v1.Greeter',
        method: 'SayHello',
        metadata: [],
        message: '{}',
      };
      expect(record({ request, failure: new Error('Bad URL') })).toMatchObject({
        protocol: 'grpc',
        response: { status: 2, body: 'Bad URL' },
      });
    });

    const graphql = (patch: Partial<HttpRequest['body']> = {}): HttpRequest => ({
      ...(requestCompleteInfo().request as HttpRequest),
      method: 'PUT',
      params: [{ id: 'p', key: 'v', value: '2', enabled: true }],
      body: { type: 'graphql', raw: 'query Me { me }', graphqlVariables: '{"a":1}', ...patch },
    });

    it('records a saved GraphQL request in the shape it was sent', () => {
      expect(record({ request: graphql() })).toMatchObject({
        protocol: 'graphql',
        runId: 'run',
        request: {
          method: 'POST',
          url: 'https://example.test?v=2',
          headers: { 'Content-Type': 'application/json' },
        },
        nativeDraft: { kind: 'graphql', query: 'query Me { me }', variables: '{"a":1}' },
      });
    });

    const base = { id: 'x', name: 'X', auth: { type: 'none' as const } };
    const row = (key: string, value: string) => ({ id: key, key, value, enabled: true });

    it('records a saved gRPC request with a draft', () => {
      const request = {
        ...base,
        type: 'grpc' as const,
        methodType: 'unary' as const,
        url: 'http://{{host}}',
        service: 'greet.v1.Greeter',
        method: 'SayHello',
        metadata: [row('x-trace', 'abc')],
        message: '{"name":"{{who}}"}',
      };
      expect(record({ request })).toMatchObject({
        protocol: 'grpc',
        runId: 'run',
        request: { method: 'greet.v1.Greeter/SayHello' },
        nativeDraft: {
          kind: 'grpc',
          url: 'http://{{host}}',
          service: 'greet.v1.Greeter',
          method: 'SayHello',
          message: '{"name":"{{who}}"}',
        },
      });
    });

    it('records a saved MCP request with its method, params and a draft', () => {
      const request = {
        ...base,
        type: 'mcp' as const,
        transport: 'streamable-http' as const,
        url: 'https://mcp.test/mcp',
        headers: [row('x-team', 'a')],
        defaultMethod: 'tools/call',
        defaultParams: '{"name":"echo"}',
      };
      const response = {
        ...requestCompleteInfo().response!,
        statusText: 'Tool error',
        mcpOutcome: 'tool-error' as const,
      };
      expect(record({ request, response })).toMatchObject({
        protocol: 'mcp',
        runId: 'run',
        request: { method: 'tools/call', body: '{"name":"echo"}' },
        response: { status: 0, statusText: 'Tool error' },
        nativeDraft: { kind: 'mcp', method: 'tools/call', params: '{"name":"echo"}' },
      });
    });

    it('records a saved SSE request', () => {
      const request = {
        ...base,
        type: 'sse' as const,
        url: 'https://sse.test',
        headers: [row('x-team', 'a')],
      };
      expect(record({ request } as Partial<RequestCompleteInfo>)).toMatchObject({
        protocol: 'sse',
        runId: 'run',
        request: { method: 'SSE', url: 'https://sse.test', headers: { 'x-team': 'a' } },
      });
    });

    it('keeps GraphQL variables that are JSON only after substitution', () => {
      const entry = record({
        request: graphql({ graphqlVariables: '{"n": {{n}}}', graphqlOperationName: 'Me' }),
      });
      expect(entry.request.body).toBe(
        '{"query":"query Me { me }","operationName":"Me","variables":{"n": {{n}}}}'
      );
      expect(entry.nativeDraft.variables).toBe('{"n": {{n}}}');
    });
  });

  it('stores a naturally completed run', async () => {
    const pending = deferred<CollectionRunResult>();
    mocks.runCollection.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useCollectionRun());
    const completed = runResult('completed');

    act(() => result.current.start(startArgs()));
    await act(async () => {
      pending.resolve(completed);
      await pending.promise;
    });

    expect(result.current.running).toBe(false);
    expect(mocks.addRun).toHaveBeenCalledWith(completed);
  });
});
