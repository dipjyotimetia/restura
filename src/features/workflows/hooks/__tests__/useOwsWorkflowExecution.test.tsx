import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { protocolRegistry } from '@/features/registry/registry';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useConsoleStore } from '@/store/useConsoleStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import type { OwsStoredWorkflow } from '@/store/useWorkflowStore';
import { useOwsWorkflowExecution } from '../useOwsWorkflowExecution';

const runRequest = vi.fn();
const injectVariables = vi.fn((request) => request);

const workflow: OwsStoredWorkflow = {
  id: 'workflow-1',
  collectionId: 'collection-1',
  document: {
    document: { dsl: '1.0.3', namespace: 'restura', name: 'native', version: '1.0.0' },
    do: [
      {
        request: {
          call: 'http',
          with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
        },
      },
    ],
  },
  bindings: {
    version: 1,
    tasks: {
      '/do/0/request': {
        kind: 'saved-request',
        call: 'http',
        resourceId: 'Saved%20request',
      },
    },
  },
  layout: { version: 1, nodes: {} },
  createdAt: 1,
  updatedAt: 1,
};

/** The variables the last request was sent with. */
const sentVariables = () =>
  (runRequest.mock.lastCall as [unknown, { variables: Record<string, string> }] | undefined)?.[1]
    .variables;

/** `names` as calls of the saved request, in order, around any other tasks. */
function chain(...tasks: Array<string | Record<string, unknown>>): OwsStoredWorkflow {
  const target = { kind: 'saved-request', call: 'http', resourceId: 'Saved%20request' } as const;
  const bindings: OwsStoredWorkflow['bindings'] = { version: 1, tasks: {} };
  const call = {
    call: 'http',
    with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
  };
  const steps = tasks.map((task, index) => {
    if (typeof task !== 'string') return task;
    bindings.tasks[`/do/${index}/${task}`] = target;
    return { [task]: call };
  });
  return {
    ...workflow,
    document: { ...workflow.document, do: steps } as OwsStoredWorkflow['document'],
    bindings,
  };
}

async function runWorkflow(wf: OwsStoredWorkflow) {
  const { result } = renderHook(() => useOwsWorkflowExecution());
  await act(async () => {
    await result.current.run(wf);
  });
  return result.current;
}

describe('useOwsWorkflowExecution', () => {
  beforeEach(() => {
    runRequest.mockReset();
    injectVariables.mockClear();
    vi.spyOn(protocolRegistry, 'get').mockReturnValue({
      id: 'http',
      label: 'HTTP',
      tabType: 'http',
      defaultRequest: vi.fn(),
      injectVariables,
      runRequest,
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'collection-1',
          name: 'Collection',
          auth: { type: 'none' },
          variables: [{ key: 'collectionVar', value: 'collection', enabled: true }],
          items: [
            {
              id: 'item-1',
              name: 'Saved request',
              type: 'request',
              request: {
                id: 'request-1',
                name: 'Saved request',
                type: 'http',
                method: 'GET',
                url: 'https://example.test/saved',
                headers: [],
                params: [],
                body: { type: 'none' },
                auth: { type: 'none' },
              },
            },
          ],
        },
      ],
    } as never);
    useGlobalsStore.setState({ vars: { globalVar: 'global' } });
    useEnvironmentStore.setState({ activeEnvironmentId: null, environments: [] });
  });

  it('runs only the saved HTTP resource through the registered protocol adapter', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(workflow);
    });

    expect(runRequest).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'http', url: 'https://example.test/saved' }),
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        variables: { globalVar: 'global', collectionVar: 'collection' },
        secretNames: [],
      })
    );
    expect(result.current.result?.status).toBe('success');
  });

  it("runs with a global environment and its sub-environment, never another collection's", async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    const row = (key: string, value: string) => ({ id: key, key, value, enabled: true });
    const environments = (collectionId?: string) =>
      [
        { id: 'base', name: 'Base', variables: [row('host', 'base'), row('only', 'base')] },
        { id: 'sub', name: 'Sub', parentId: 'base', variables: [row('host', 'sub')] },
      ].map((environment) => ({ ...environment, ...(collectionId ? { collectionId } : {}) }));
    useEnvironmentStore.setState({ activeEnvironmentId: 'sub', environments: environments() });
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(workflow);
    });
    expect(sentVariables()).toMatchObject({ host: 'sub', only: 'base' });

    act(() => {
      useEnvironmentStore.setState({ environments: environments('collection-2') });
    });
    await act(async () => {
      await result.current.run(workflow);
    });
    expect(sentVariables()).not.toHaveProperty('host');
  });

  it('persists a refreshed OAuth2 token the saved request owns and reuses it on the next step', async () => {
    const oauth2 = {
      accessToken: 'at-0',
      refreshToken: 'rt-0',
      tokenUrl: 'https://idp.test/token',
    };
    useCollectionStore.setState((state) => ({
      collections: state.collections.map((collection) => ({
        ...collection,
        items: collection.items.map((item) =>
          item.request
            ? { ...item, request: { ...item.request, auth: { type: 'oauth2', oauth2 } } }
            : item
        ),
      })),
    }));
    const sent: Array<string | undefined> = [];
    let generation = 0;
    runRequest.mockImplementation(
      async (
        request: { auth: { oauth2?: { refreshToken?: string } } },
        ctx: { onAuthRefreshed?: (auth: unknown) => void }
      ) => {
        sent.push(request.auth.oauth2?.refreshToken);
        generation += 1;
        ctx.onAuthRefreshed?.({
          type: 'oauth2',
          oauth2: { ...oauth2, accessToken: `at-${generation}`, refreshToken: `rt-${generation}` },
        });
        return { status: 200, headers: {}, body: 'ok', size: 2, time: 1 };
      }
    );
    const twoSteps: OwsStoredWorkflow = {
      ...workflow,
      document: {
        ...workflow.document,
        do: [
          {
            first: {
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            },
          },
          {
            second: {
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      },
      bindings: {
        version: 1,
        tasks: {
          '/do/0/first': { kind: 'saved-request', call: 'http', resourceId: 'Saved%20request' },
          '/do/1/second': { kind: 'saved-request', call: 'http', resourceId: 'Saved%20request' },
        },
      },
    };
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(twoSteps);
    });

    expect(sent).toEqual(['rt-0', 'rt-1']);
    const stored = useCollectionStore.getState().collections[0]?.items[0]?.request;
    if (stored?.type !== 'http') throw new Error('expected the saved HTTP request');
    expect(stored.auth.oauth2?.refreshToken).toBe('rt-2');
  });

  it('names secret variables from every scope to the protocol adapter', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    useEnvironmentStore.setState({
      activeEnvironmentId: 'env',
      environments: [
        {
          id: 'env',
          name: 'env',
          variables: [{ id: 'v', key: ' envSecret ', value: 'x', secret: true, enabled: true }],
        },
      ],
    });
    useCollectionStore.setState((state) => ({
      collections: state.collections.map((collection) => ({
        ...collection,
        variables: [{ id: 'c', key: 'colSecret', value: 'y', secret: true, enabled: true }],
      })),
    }));
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(workflow);
    });

    expect(runRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ secretNames: ['envSecret', 'colSecret'] })
    );
  });

  describe('a request that did not succeed', () => {
    it('fails the step on a status outside 2xx and stops the workflow', async () => {
      runRequest.mockResolvedValue({
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        body: '',
      });
      const state = await runWorkflow(chain('first', 'second'));
      expect(state.result?.status).toBe('failed');
      expect(state.result?.error).toBe('Saved request "Saved request" returned 400 Bad Request.');
      expect(runRequest).toHaveBeenCalledTimes(1);
    });

    it('fails the step when no response came back, whatever the placeholder says', async () => {
      runRequest.mockImplementation(async (_request, ctx) => {
        ctx.onTransportError('connect ECONNREFUSED 127.0.0.1:1');
        return { status: 502, statusText: 'Proxy Error', headers: {}, body: '' };
      });
      const state = await runWorkflow(chain('first'));
      expect(state.steps[0]).toMatchObject({
        status: 'failed',
        error: 'connect ECONNREFUSED 127.0.0.1:1',
      });
    });

    it('lets try / catch recover from it', async () => {
      runRequest.mockResolvedValue({ status: 500, headers: {}, body: '' });
      const wf = chain('first');
      const state = await runWorkflow({
        ...wf,
        document: {
          ...wf.document,
          do: [
            {
              guarded: {
                try: wf.document.do,
                catch: { as: 'problem', do: [{ note: { set: { said: '${.problem.message}' } } }] },
              },
            },
          ],
        } as OwsStoredWorkflow['document'],
        bindings: {
          version: 1,
          tasks: {
            '/do/0/guarded/try/0/first': {
              kind: 'saved-request',
              call: 'http',
              resourceId: 'Saved%20request',
            },
          },
        },
      });
      expect(state.result).toMatchObject({
        status: 'success',
        variables: { said: 'Saved request "Saved request" returned 500.' },
      });
    });
  });

  describe('passing a value to the next step', () => {
    it('reads a field of a JSON response body', async () => {
      runRequest.mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: '{"token":"t-1","user":{"id":7}}',
      });
      const wf = chain('login', { pick: { set: { token: '${.login.body.token}' } } }, 'use');
      const state = await runWorkflow(wf);
      expect(state.result?.status).toBe('success');
      expect(sentVariables()).toMatchObject({ token: 't-1' });
      expect(state.result?.variables.login).toMatchObject({
        body: { user: { id: 7 } },
        responseBody: '{"token":"t-1","user":{"id":7}}',
      });
    });

    it.each(['collectionMutations', 'environmentMutations', 'variables'])(
      'carries a script write (%s) into the next request and the workflow scope',
      async (kind) => {
        runRequest.mockImplementation(async (_request, ctx) => {
          if (runRequest.mock.calls.length === 1) {
            ctx.onScriptResult({
              test: {
                success: true,
                logs: [],
                errors: [],
                // A write shows in `variables` too, as the executor reports it.
                variables: { ...ctx.variables, token: 'from-script' },
                ...(kind === 'variables' ? {} : { [kind]: { token: 'from-script' } }),
              },
            });
          }
          return { status: 200, headers: {}, body: '' };
        });
        const state = await runWorkflow(
          chain('login', { copy: { set: { seen: '${.token}' } } }, 'use')
        );
        expect(sentVariables()).toMatchObject({ token: 'from-script', seen: 'from-script' });
        expect(state.result?.status).toBe('success');
      }
    );
  });

  describe('scripts of a bound request', () => {
    const phase = { success: false, logs: [], errors: [] as string[] };
    const answer = (test: object) => {
      runRequest.mockImplementation(async (_request, ctx) => {
        ctx.onScriptResult({ test: { ...phase, ...test } });
        return { status: 200, statusText: 'OK', headers: {}, body: '{}' };
      });
    };
    const failing = { tests: [{ name: 'must be 2', passed: false, error: 'expected 1' }] };

    it('fails the step on a failed test, and names it', async () => {
      answer({ ...failing, variables: { token: 'kept' } });
      const state = await runWorkflow(chain('first', 'second'));
      expect(state.result?.status).toBe('failed');
      expect(state.steps).toHaveLength(1);
      expect(state.steps[0]?.error).toBe(
        'Saved request "Saved request": 1 test failed: must be 2 (expected 1)'
      );
      expect(state.result?.variables).toMatchObject({ token: 'kept' });
    });

    it('fails the step on a script that crashed', async () => {
      answer({ errors: ["ReferenceError: 'x' is not defined (line 1)"] });
      const state = await runWorkflow(chain('first'));
      expect(state.steps[0]?.error).toContain("its script failed: ReferenceError: 'x' is not");
    });

    it('goes on past passed and skipped tests', async () => {
      const tests = [
        { name: 'a', passed: true },
        { name: 'b', passed: false, skipped: true },
      ];
      answer({ success: true, tests });
      expect((await runWorkflow(chain('first', 'second'))).result?.status).toBe('success');
    });
  });

  describe('console', () => {
    beforeEach(() => useConsoleStore.setState({ entries: [] }));

    it('shows every request a workflow sent, as a collection run does', async () => {
      runRequest.mockImplementation(async (_request, ctx) => {
        ctx.onRequestSent({ url: 'https://example.test/saved?x=1', headers: { a: 'b' } });
        ctx.onScriptResult({
          test: { success: false, logs: [], errors: [], tests: [{ name: 't', passed: false }] },
        });
        return { id: 'res', status: 200, statusText: 'OK', headers: {}, body: 'hi', size: 2 };
      });
      await runWorkflow(chain('first'));
      const [entry, ...more] = useConsoleStore.getState().entries;
      expect(more).toEqual([]);
      expect(entry).toMatchObject({ runLabel: 'native', tests: [{ name: 't', passed: false }] });
      expect(JSON.stringify(entry)).toContain('https://example.test/saved?x=1');
    });

    it('shows a request that got no response, but not one the user stopped', async () => {
      runRequest.mockRejectedValueOnce(new Error('no route'));
      const state = await runWorkflow(chain('first'));
      expect(state.steps[0]?.error).toBe('no route');
      expect(useConsoleStore.getState().entries).toHaveLength(1);

      const { result } = renderHook(() => useOwsWorkflowExecution());
      runRequest.mockImplementationOnce(async (_request, { signal }) => {
        result.current.stop();
        signal.throwIfAborted();
      });
      await act(async () => {
        await result.current.run(chain('first'));
      });
      expect(result.current.result?.status).toBe('stopped');
      expect(useConsoleStore.getState().entries).toHaveLength(1);
    });
  });

  it('sends nothing when a later step points at a request that is gone', async () => {
    const wf = chain('first', 'second');
    wf.bindings.tasks['/do/1/second'] = {
      kind: 'saved-request',
      call: 'http',
      resourceId: 'Renamed',
    };
    const state = await runWorkflow(wf);
    expect(state.steps).toEqual([
      expect.objectContaining({
        taskPath: '/do/1/second',
        error: 'Workflow binding Renamed does not resolve to a saved HTTP request.',
      }),
    ]);
    expect(runRequest).not.toHaveBeenCalled();
  });

  it('records a request its script skips as a skipped step and goes on', async () => {
    runRequest.mockImplementationOnce(async (_request, ctx) => {
      expect(ctx.protocolOptions).toMatchObject({ honorSkipRequest: true });
      const execution = { skipRequested: true };
      const variables = { ...ctx.variables, seen: 'from-script' };
      ctx.onScriptResult({
        preRequest: { success: true, logs: [], errors: [], variables, execution },
      });
      return { status: 0, statusText: 'Skipped', headers: {}, body: '' };
    });
    runRequest.mockResolvedValueOnce({ status: 200, headers: {}, body: '' });
    const state = await runWorkflow(chain('login', 'use'));
    expect(state.result?.status).toBe('success');
    expect(state.steps.map((step) => step.status)).toEqual(['skipped', 'success']);
    expect(state.result?.variables).not.toHaveProperty('login');
    expect(sentVariables()).toMatchObject({ seen: 'from-script' });
  });

  it('reports steps while the workflow is still running', async () => {
    let finishSecond: (() => void) | undefined;
    runRequest.mockResolvedValueOnce({ status: 200, headers: {}, body: '' });
    runRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSecond = () => resolve({ status: 200, headers: {}, body: '' });
        })
    );
    const { result } = renderHook(() => useOwsWorkflowExecution());
    let run: Promise<unknown> | undefined;
    act(() => {
      run = result.current.run(chain('first', 'second'));
    });
    await waitFor(() => expect(result.current.runningPath).toBe('/do/1/second'));
    expect(result.current.steps.map((step) => step.taskPath)).toEqual(['/do/0/first']);
    await act(async () => {
      finishSecond?.();
      await run;
    });
    expect(result.current.steps).toHaveLength(2);
    expect(result.current.runningPath).toBeNull();
  });

  it.each([
    [
      'a request with an unsupported auth of its own',
      {
        id: 'item-1',
        name: 'Saved request',
        type: 'request',
        _postman: { auth: { type: 'jwt' } },
        request: 'REQ',
      },
      /"jwt"/,
    ],
    [
      'a hawk-folder child',
      {
        id: 'hf',
        name: 'HF',
        type: 'folder',
        _postman: { auth: { type: 'hawk' } },
        items: [{ id: 'item-1', name: 'Saved request', type: 'request', request: 'REQ' }],
      },
      /"hawk" \(inherited from "HF"\)/,
    ],
  ])('refuses %s instead of sending the collection bearer (#1232)', async (_l, node, reason) => {
    const savedRequest = {
      id: 'request-1',
      name: 'Saved request',
      type: 'http',
      method: 'GET',
      url: 'https://example.test/saved',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
    };
    const withRequest = JSON.parse(
      JSON.stringify(node).replaceAll('"REQ"', JSON.stringify(savedRequest))
    );
    useCollectionStore.setState({
      collections: [
        {
          id: 'collection-1',
          name: 'Collection',
          auth: { type: 'bearer', bearer: { token: 'collection-secret' } },
          variables: [],
          items: [withRequest],
        },
      ],
    } as never);
    const bound: OwsStoredWorkflow =
      'items' in node
        ? {
            ...workflow,
            bindings: {
              version: 1,
              tasks: {
                '/do/0/request': {
                  kind: 'saved-request',
                  call: 'http',
                  resourceId: 'HF/Saved%20request',
                },
              },
            },
          }
        : workflow;
    const { result } = renderHook(() => useOwsWorkflowExecution());
    await act(async () => {
      await result.current.run(bound);
    });
    expect(runRequest).not.toHaveBeenCalled();
    expect(result.current.result).toMatchObject({ status: 'failed' });
    expect(result.current.result?.steps[0]?.error).toMatch(reason);
  });

  it('applies the nearest folder auth, not only the collection auth', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    useCollectionStore.setState({
      collections: [
        {
          id: 'collection-1',
          name: 'Collection',
          auth: { type: 'bearer', bearer: { token: 'collection' } },
          variables: [],
          items: [
            {
              id: 'f',
              name: 'F',
              type: 'folder',
              auth: { type: 'bearer', bearer: { token: 'folder' } },
              items: [
                {
                  id: 'item-1',
                  name: 'Saved request',
                  type: 'request',
                  request: {
                    id: 'request-1',
                    name: 'Saved request',
                    type: 'http',
                    method: 'GET',
                    url: 'https://example.test/saved',
                    headers: [],
                    params: [],
                    body: { type: 'none' },
                    auth: { type: 'none' },
                  },
                },
              ],
            },
          ],
        },
      ],
    } as never);
    const { result } = renderHook(() => useOwsWorkflowExecution());
    await act(async () => {
      await result.current.run({
        ...workflow,
        bindings: {
          version: 1,
          tasks: {
            '/do/0/request': {
              kind: 'saved-request',
              call: 'http',
              resourceId: 'F/Saved%20request',
            },
          },
        },
      });
    });
    expect(runRequest).toHaveBeenCalledWith(
      expect.objectContaining({ auth: { type: 'bearer', bearer: { token: 'folder' } } }),
      expect.anything()
    );
  });

  it('resolves a Git-stable saved-request logical path instead of a regenerated request id', async () => {
    runRequest.mockResolvedValue({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    useCollectionStore.setState({
      collections: [
        {
          id: 'collection-1',
          name: 'Collection',
          auth: { type: 'none' },
          variables: [],
          items: [
            {
              id: 'folder-1',
              name: 'Users',
              type: 'folder',
              variables: [
                { id: 'fv', key: 'folderSecret', value: 'fs', secret: true, enabled: true },
                { id: 'fp', key: 'folderVar', value: 'fv-value', enabled: true },
              ],
              items: [
                {
                  id: 'item-1',
                  name: 'Saved request',
                  type: 'request',
                  request: {
                    id: 'regenerated-runtime-id',
                    name: 'Saved request',
                    type: 'http',
                    method: 'GET',
                    url: 'https://example.test/saved',
                    headers: [],
                    params: [],
                    body: { type: 'none' },
                    auth: { type: 'none' },
                  },
                },
              ],
            },
          ],
        },
      ],
    } as never);
    const pathBoundWorkflow: OwsStoredWorkflow = {
      ...workflow,
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': {
            kind: 'saved-request',
            call: 'http',
            resourceId: 'Users/Saved%20request',
          },
        },
      },
    };
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(pathBoundWorkflow);
    });

    expect(runRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.test/saved' }),
      expect.objectContaining({
        secretNames: expect.arrayContaining(['folderSecret']),
        variables: expect.objectContaining({ folderVar: 'fv-value' }),
      })
    );
  });

  it('routes a typed GraphQL binding through the GraphQL adapter and fails GraphQL error envelopes', async () => {
    runRequest.mockResolvedValue({
      status: 200,
      headers: {},
      body: JSON.stringify({ errors: [{ message: 'mutation denied' }] }),
      size: 2,
      time: 1,
    });
    useCollectionStore.setState({
      collections: [
        {
          id: 'collection-1',
          name: 'Collection',
          auth: { type: 'none' },
          variables: [],
          items: [
            {
              id: 'item-1',
              name: 'GraphQL request',
              type: 'request',
              request: {
                id: 'graphql-1',
                name: 'GraphQL request',
                type: 'http',
                method: 'POST',
                url: 'https://example.test/graphql',
                headers: [],
                params: [],
                body: { type: 'graphql', raw: JSON.stringify({ query: 'query Q { me { id } }' }) },
                auth: { type: 'none' },
              },
            },
          ],
        },
      ],
    } as never);
    const graphqlWorkflow: OwsStoredWorkflow = {
      ...workflow,
      document: {
        ...workflow.document,
        do: [
          {
            request: {
              call: 'http',
              with: { method: 'POST', endpoint: { uri: 'restura://saved-request' } },
            },
          },
        ],
      },
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': {
            kind: 'saved-request',
            call: 'http',
            protocol: 'graphql',
            resourceId: 'GraphQL%20request',
          },
        },
      },
    };
    const { result } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      await result.current.run(graphqlWorkflow);
    });

    expect(protocolRegistry.get).toHaveBeenCalledWith('graphql');
    expect(result.current.result).toMatchObject({ status: 'failed' });
    expect(result.current.result?.steps[0]?.error).toContain('mutation denied');
  });

  it('rejects concurrent starts instead of letting an older run overwrite a newer run state', async () => {
    let resolveRequest: ((value: unknown) => void) | undefined;
    runRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        })
    );
    const { result } = renderHook(() => useOwsWorkflowExecution());

    let firstRun: Promise<unknown> | undefined;
    await act(async () => {
      firstRun = result.current.run(workflow);
    });
    expect(result.current.isRunning).toBe(true);
    await expect(result.current.run(workflow)).rejects.toThrow('already running');

    resolveRequest?.({ status: 200, headers: {}, body: 'ok', size: 2, time: 1 });
    await act(async () => {
      await firstRun;
    });
    expect(result.current.isRunning).toBe(false);
  });

  it('aborts an active workflow when its execution surface unmounts', async () => {
    let signal: AbortSignal | undefined;
    runRequest.mockImplementation(
      (_request, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = options.signal;
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
        })
    );
    const { result, unmount } = renderHook(() => useOwsWorkflowExecution());

    await act(async () => {
      void result.current.run(workflow).catch(() => undefined);
    });
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });

  describe('preflight and dispatch guards', () => {
    const okResponse = { status: 200, headers: {}, body: 'ok', size: 2, time: 1 };

    function withRequest(request: Record<string, unknown>) {
      useCollectionStore.setState({
        collections: [
          {
            id: 'collection-1',
            name: 'Collection',
            auth: { type: 'none' },
            variables: [],
            items: [
              {
                id: 'item-1',
                name: 'Saved request',
                type: 'request',
                request: {
                  id: 'request-1',
                  name: 'Saved request',
                  type: 'http',
                  method: 'GET',
                  url: 'https://example.test/saved',
                  headers: [],
                  params: [],
                  body: { type: 'none' },
                  auth: { type: 'none' },
                  ...request,
                },
              },
            ],
          },
        ],
      } as never);
    }

    async function runExpectingStepError(wf: OwsStoredWorkflow) {
      const { result } = renderHook(() => useOwsWorkflowExecution());
      await act(async () => {
        await result.current.run(wf).catch(() => undefined);
      });
      return result.current;
    }

    it('rejects a workflow whose collection no longer exists', async () => {
      const { result } = renderHook(() => useOwsWorkflowExecution());
      await expect(result.current.run({ ...workflow, collectionId: 'gone' })).rejects.toThrow(
        'collection is unavailable'
      );
      expect(result.current.isRunning).toBe(false);
    });

    it('fails the step when the binding does not resolve to a saved request', async () => {
      const wf: OwsStoredWorkflow = {
        ...workflow,
        bindings: {
          version: 1,
          tasks: {
            '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'Nope' },
          },
        },
      };
      const state = await runExpectingStepError(wf);
      expect(state.result?.status).toBe('failed');
      expect(state.result?.steps[0]?.error).toContain('does not resolve to a saved HTTP request');
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('refuses a bindings file it does not know, and says so', async () => {
      const wf = { ...workflow, bindings: { ...workflow.bindings, version: 2 } };
      const state = await runExpectingStepError(wf as never);
      expect(state).toMatchObject({ result: null, isRunning: false });
      expect(state.error).toBeTruthy();
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('names a saved GraphQL request whose query cannot be read before it runs', async () => {
      withRequest({ method: 'POST', body: { type: 'graphql', raw: 'query {' } });
      const target = { kind: 'saved-request', call: 'http', protocol: 'graphql' } as const;
      const state = await runExpectingStepError({
        ...workflow,
        bindings: {
          version: 1,
          tasks: { '/do/0/request': { ...target, resourceId: 'Saved%20request' } },
        },
      });
      expect(state.error).toMatch(/Saved%20request is invalid/);
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('fails the step when the saved request is not HTTP', async () => {
      withRequest({ type: 'sse' });
      const state = await runExpectingStepError(workflow);
      expect(state.result?.steps[0]?.error).toContain('does not resolve to a saved HTTP request');
    });

    it('fails the step when the call method differs from the saved request method', async () => {
      withRequest({ method: 'DELETE' });
      const state = await runExpectingStepError(workflow);
      expect(state.result?.steps[0]?.error).toContain(
        'method GET does not match saved request method DELETE'
      );
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('refuses to run a plain HTTP binding against a saved GraphQL request', async () => {
      withRequest({
        method: 'GET',
        body: { type: 'graphql', raw: JSON.stringify({ query: 'query Q { me { id } }' }) },
      });
      const state = await runExpectingStepError(workflow);
      expect(state.result?.status ?? 'rejected').not.toBe('success');
      expect(runRequest).not.toHaveBeenCalled();
    });

    it('fails the step when the protocol adapter is unavailable', async () => {
      vi.spyOn(protocolRegistry, 'get').mockReturnValue(undefined);
      const state = await runExpectingStepError(workflow);
      expect(state.result?.steps[0]?.error).toContain('HTTP protocol adapter is unavailable');
    });

    it('leaves substitution to the adapter, so a pre-request write counts in its own request', async () => {
      withRequest({ url: 'https://example.test/{{tier}}' });
      runRequest.mockResolvedValue(okResponse);
      const state = await runExpectingStepError(workflow);
      expect(state.result?.status).toBe('success');
      expect(injectVariables).not.toHaveBeenCalled();
      expect(runRequest.mock.lastCall?.[0]).toMatchObject({ url: 'https://example.test/{{tier}}' });
    });

    it('layers the base and sub environment variables into the request scope', async () => {
      runRequest.mockResolvedValue(okResponse);
      useEnvironmentStore.setState({
        activeEnvironmentId: 'sub',
        environments: [
          {
            id: 'base',
            name: 'Base',
            collectionId: 'collection-1',
            variables: [{ key: 'tier', value: 'base', enabled: true }],
          },
          {
            id: 'sub',
            name: 'Sub',
            parentId: 'base',
            collectionId: 'collection-1',
            variables: [{ key: 'sub', value: 'yes', enabled: true }],
          },
        ],
      } as never);
      const state = await runExpectingStepError(workflow);
      expect(state.result?.status).toBe('success');
      expect(sentVariables()).toMatchObject({ tier: 'base', sub: 'yes' });
    });

    it('ignores an active environment that belongs to another collection', async () => {
      runRequest.mockResolvedValue(okResponse);
      useEnvironmentStore.setState({
        activeEnvironmentId: 'other',
        environments: [
          {
            id: 'other',
            name: 'Other',
            collectionId: 'collection-2',
            variables: [{ key: 'leak', value: 'x', enabled: true }],
          },
        ],
      } as never);
      await runExpectingStepError(workflow);
      expect(sentVariables()).not.toHaveProperty('leak');
    });

    it('stop() aborts the in-flight call and leaves the hook idle with an error', async () => {
      let signal: AbortSignal | undefined;
      runRequest.mockImplementation(
        (_request, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal = options.signal;
            options.signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      );
      const { result } = renderHook(() => useOwsWorkflowExecution());
      let pending: Promise<unknown> | undefined;
      await act(async () => {
        pending = result.current.run(workflow).catch(() => undefined);
      });
      act(() => result.current.stop());
      await act(async () => {
        await pending;
      });
      expect(signal?.aborted).toBe(true);
      expect(result.current.isRunning).toBe(false);
    });

    it('stop() is a no-op when nothing is running', () => {
      const { result } = renderHook(() => useOwsWorkflowExecution());
      expect(() => result.current.stop()).not.toThrow();
    });

    it('getMutationSteps is empty for an unknown collection and for non-mutating workflows', () => {
      const { result } = renderHook(() => useOwsWorkflowExecution());
      expect(result.current.getMutationSteps({ ...workflow, collectionId: 'gone' })).toEqual([]);
      expect(result.current.getMutationSteps(workflow)).toEqual([]);
    });

    it('requires confirmation before running a GraphQL mutation step', async () => {
      withRequest({
        method: 'POST',
        body: {
          type: 'graphql',
          raw: JSON.stringify({ query: 'mutation Drop { dropAll }' }),
        },
      });
      const wf: OwsStoredWorkflow = {
        ...workflow,
        document: {
          ...workflow.document,
          do: [
            {
              request: {
                call: 'http',
                with: { method: 'POST', endpoint: { uri: 'restura://saved-request' } },
              },
            },
          ],
        },
        bindings: {
          version: 1,
          tasks: {
            '/do/0/request': {
              kind: 'saved-request',
              call: 'http',
              protocol: 'graphql',
              resourceId: 'Saved%20request',
            },
          },
        },
      };
      const { result } = renderHook(() => useOwsWorkflowExecution());
      expect(result.current.getMutationSteps(wf).map((m) => m.name)).toContain('Drop');
      await expect(result.current.run(wf)).rejects.toThrow('GraphQL mutation steps');
      expect(runRequest).not.toHaveBeenCalled();
      runRequest.mockResolvedValue(okResponse);
      await act(async () => {
        await result.current.run(wf, { allowGraphqlMutations: true });
      });
      expect(runRequest).toHaveBeenCalledTimes(1);
    });
  });
});
