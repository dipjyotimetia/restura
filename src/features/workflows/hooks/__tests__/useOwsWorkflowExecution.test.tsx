import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { protocolRegistry } from '@/features/registry/registry';
import { useCollectionStore } from '@/store/useCollectionStore';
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

    expect(injectVariables).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'http', url: 'https://example.test/saved' }),
      expect.objectContaining({ globalVar: 'global', collectionVar: 'collection' }),
      []
    );
    expect(runRequest).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'http', url: 'https://example.test/saved' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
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
    expect(injectVariables.mock.lastCall?.[1 as never]).toMatchObject({
      host: 'sub',
      only: 'base',
    });

    act(() => {
      useEnvironmentStore.setState({ environments: environments('collection-2') });
    });
    await act(async () => {
      await result.current.run(workflow);
    });
    expect(injectVariables.mock.lastCall?.[1 as never]).not.toHaveProperty('host');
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

    expect(injectVariables).toHaveBeenCalledWith(expect.anything(), expect.anything(), [
      'envSecret',
      'colSecret',
    ]);
    expect(runRequest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ secretNames: ['envSecret', 'colSecret'] })
    );
  });

  it.each([
    [
      'an explicit Postman noauth request',
      {
        id: 'item-1',
        name: 'Saved request',
        type: 'request',
        _postman: { noauth: true },
        request: 'REQ',
      },
      /"No Auth"/,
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

    it('skips variable injection when the adapter has none', async () => {
      runRequest.mockResolvedValue(okResponse);
      vi.spyOn(protocolRegistry, 'get').mockReturnValue({
        id: 'http',
        label: 'HTTP',
        tabType: 'http',
        defaultRequest: vi.fn(),
        runRequest,
      });
      const state = await runExpectingStepError(workflow);
      expect(state.result?.status).toBe('success');
      expect(runRequest).toHaveBeenCalledTimes(1);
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
      expect(injectVariables).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ tier: 'base', sub: 'yes' }),
        []
      );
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
      expect((injectVariables.mock.calls as unknown[][])[0]?.[1]).not.toHaveProperty('leak');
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
