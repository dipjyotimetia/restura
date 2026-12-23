import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunContext } from '@/features/registry/types';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import type { Response as ApiResponse, Collection, HttpRequest } from '@/types';
import type { RunnableRequest } from '../flattenRunnables';

const phases: Array<Record<string, string | null> | undefined> = [];
const seenVariables: Array<Record<string, string>> = [];
const seenEnvironment: Array<unknown> = [];

const runRequestMock = vi.fn(async (_req: unknown, ctx: RunContext): Promise<ApiResponse> => {
  seenVariables.push({ ...ctx.variables });
  seenEnvironment.push(ctx.protocolOptions?.environmentVars);
  const mutations = phases.shift();
  if (mutations) {
    const variables = { ...ctx.variables };
    for (const [key, value] of Object.entries(mutations)) {
      if (value === null) delete variables[key];
      else variables[key] = value;
    }
    ctx.onScriptResult?.({
      test: {
        success: true,
        logs: [],
        errors: [],
        variables,
        environmentMutations: mutations,
      } as never,
    });
  }
  return {
    id: 'r',
    requestId: 'req',
    status: 200,
    statusText: 'OK',
    headers: {},
    body: '',
    size: 0,
    time: 1,
    timestamp: Date.now(),
  };
});

vi.mock('@/features/registry/registry', () => ({
  protocolRegistry: {
    get: (id: string) => (id === 'http' ? { id: 'http', runRequest: runRequestMock } : undefined),
  },
}));

import { resetScriptEnvironmentApprovals } from '@/features/environments/lib/scriptEnvironmentMutations';
import { attachScriptOutcome } from '@/features/http/lib/requestScriptPhases';
import { runCollection } from '../collectionRunner';

function runnable(id: string): RunnableRequest {
  const request: HttpRequest = {
    id,
    name: id,
    type: 'http',
    method: 'GET',
    url: 'https://example.test',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
  return { itemId: id, name: id, request };
}

const collection: Collection = { id: 'c', name: 'C', items: [] };

beforeEach(() => {
  resetScriptEnvironmentApprovals();
  phases.length = 0;
  seenVariables.length = 0;
  seenEnvironment.length = 0;
  useCollectionStore.setState({ collections: [collection], activeCollectionId: null });
  useEnvironmentStore.setState({
    environments: [
      {
        id: 'env1',
        name: 'Env',
        // Scoped to the run's collection: its scripts may write without asking.
        collectionId: 'c',
        variables: [
          { id: 'v1', key: 'stale', value: 'x', enabled: true },
          { id: 'v2', key: 'base', value: 'b', enabled: true },
        ],
      },
    ],
    activeEnvironmentId: 'env1',
  });
});

describe('runCollection — pm.environment writes', () => {
  it('persists them to the run’s environment and carries them to later requests', async () => {
    phases.push({ token: 't-1', stale: null }, undefined);
    await runCollection(
      {
        collection,
        scopeName: 'C',
        runnables: [runnable('login'), runnable('me')],
        baseVars: { stale: 'x', base: 'b' },
        environmentVars: { stale: 'x', base: 'b' },
        environmentId: 'env1',
        environmentName: 'Env',
        iterations: 1,
        dataRows: [],
        delayMs: 0,
        stopOnFailure: false,
      },
      () => {},
      new AbortController().signal
    );
    expect(seenVariables[1]?.token).toBe('t-1');
    const variables = useEnvironmentStore.getState().environments[0]?.variables ?? [];
    expect(Object.fromEntries(variables.map((v) => [v.key, v.value]))).toEqual({
      base: 'b',
      token: 't-1',
    });
  });

  it('holds writes to a shared environment for the user, but carries them within the run', async () => {
    useEnvironmentStore.setState((state) => ({
      environments: state.environments.map(({ collectionId: _scope, ...env }) => env),
    }));
    phases.push({ token: 't-1', stale: null }, undefined);
    await runCollection(
      {
        collection,
        scopeName: 'C',
        runnables: [runnable('login'), runnable('me')],
        baseVars: { stale: 'x', base: 'b' },
        environmentVars: { stale: 'x', base: 'b' },
        environmentId: 'env1',
        environmentName: 'Env',
        iterations: 1,
        dataRows: [],
        delayMs: 0,
        stopOnFailure: false,
      },
      () => {},
      new AbortController().signal
    );
    expect(seenVariables[1]?.token).toBe('t-1');
    const variables = useEnvironmentStore.getState().environments[0]?.variables ?? [];
    expect(Object.fromEntries(variables.map((v) => [v.key, v.value]))).toEqual({
      stale: 'x',
      base: 'b',
    });
  });

  const runTwo = (signal = new AbortController().signal) =>
    runCollection(
      {
        collection,
        scopeName: 'C',
        runnables: [runnable('login'), runnable('me')],
        baseVars: { stale: 'x', base: 'b' },
        environmentVars: { stale: 'x', base: 'b' },
        environmentId: 'env1',
        environmentName: 'Env',
        iterations: 1,
        dataRows: [],
        delayMs: 0,
        stopOnFailure: false,
      },
      () => {},
      signal
    );
  const preRequest = {
    success: true,
    logs: [],
    errors: [],
    tests: [{ name: 'has token', passed: true }],
    variables: { stale: 'x', base: 'b', token: 't-1' },
    environmentMutations: { token: 't-1' },
    collectionMutations: { shared: 's-1' },
  };
  const savedToken = () =>
    useEnvironmentStore.getState().environments[0]?.variables.find((v) => v.key === 'token')?.value;

  it.each([
    [
      'reported',
      (ctx: RunContext) => {
        ctx.onScriptResult?.({ preRequest } as never);
        return new Error('offline');
      },
    ],
    [
      'riding on the error',
      () => {
        const error = new Error('offline');
        attachScriptOutcome(error, preRequest as never, {
          collectionVarsMutations: {},
          environmentMutations: {},
        });
        return error;
      },
    ],
  ])('keeps the pre-request writes of a request that failed (%s)', async (_how, fail) => {
    runRequestMock.mockImplementationOnce(async (_req, ctx) => {
      throw fail(ctx);
    });
    const { requests } = await runTwo();
    expect(requests[0]).toMatchObject({
      status: 'failed',
      error: 'offline',
      assertions: [{ name: 'has token', passed: true }],
    });
    expect(seenVariables[0]?.token).toBe('t-1');
    expect(savedToken()).toBe('t-1');
    expect(useCollectionStore.getState().collections[0]?.variables).toMatchObject([
      { key: 'shared', value: 's-1' },
    ]);
  });

  it('writes nothing for a request that was stopped', async () => {
    const ctrl = new AbortController();
    runRequestMock.mockImplementationOnce(async (_req, ctx) => {
      ctx.onScriptResult?.({ preRequest } as never);
      ctrl.abort();
      throw new DOMException('Request aborted', 'AbortError');
    });
    await runTwo(ctrl.signal);
    expect(savedToken()).toBeUndefined();
  });

  it('does not write anywhere when the run has no environment', async () => {
    phases.push({ token: 't-1' });
    await runCollection(
      {
        collection,
        scopeName: 'C',
        runnables: [runnable('login')],
        baseVars: {},
        iterations: 1,
        dataRows: [],
        delayMs: 0,
        stopOnFailure: false,
      },
      () => {},
      new AbortController().signal
    );
    const variables = useEnvironmentStore.getState().environments[0]?.variables ?? [];
    expect(variables.map((v) => v.key)).toEqual(['stale', 'base']);
  });
});

describe('runCollection — pm.environment scope', () => {
  it('hands protocols the environment-only map (no collection keys), with earlier env writes', async () => {
    phases.push({ token: 't-1', stale: null }, undefined);
    await runCollection(
      {
        collection: {
          ...collection,
          variables: [{ id: 'cv', key: 'colOnly', value: 'c', enabled: true }],
        },
        scopeName: 'C',
        runnables: [runnable('login'), runnable('me')],
        baseVars: { stale: 'x', base: 'b', colOnly: 'c' },
        globalVars: {},
        environmentVars: { stale: 'x', base: 'b' },
        environmentId: 'env1',
        environmentName: 'Env',
        iterations: 1,
        dataRows: [],
        delayMs: 0,
        stopOnFailure: false,
      },
      () => {},
      new AbortController().signal
    );
    expect(seenVariables[0]?.colOnly).toBe('c');
    expect(seenEnvironment).toMatchInlineSnapshot(`
      [
        {
          "base": "b",
          "stale": "x",
        },
        {
          "base": "b",
          "token": "t-1",
        },
      ]
    `);
  });
});
