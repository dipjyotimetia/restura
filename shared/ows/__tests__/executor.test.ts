import { describe, expect, it, vi } from 'vitest';
import type { OwsBindings } from '../bindings';
import { executeOwsWorkflow } from '../executor';
import type { OwsWorkflow } from '../workflow-profile';

const workflow: OwsWorkflow = {
  document: {
    dsl: '1.0.3',
    namespace: 'restura',
    name: 'native-flow',
    version: '1.0.0',
  },
  do: [{ seed: { set: { greeting: 'hello' } } }, { pause: { wait: { milliseconds: 0 } } }],
};

const bindings: OwsBindings = {
  version: 1,
  tasks: {},
};

const boundHttpWorkflow: OwsWorkflow = {
  ...workflow,
  do: [
    {
      request: {
        call: 'http',
        with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
      },
    },
  ],
};

describe('OWS executor', () => {
  it('runs only safe set and wait tasks in OWS task-path order', async () => {
    const dispatcher = { dispatch: vi.fn() };

    const result = await executeOwsWorkflow({
      workflow,
      bindings,
      variables: { input: 'value' },
      dispatcher,
    });

    expect(dispatcher.dispatch).not.toHaveBeenCalled();
    expect(result.status).toBe('success');
    expect(result.variables).toMatchObject({ greeting: 'hello' });
    expect(result.steps.map((step) => step.taskPath)).toEqual(['/do/0/seed', '/do/1/pause']);
  });

  it('fails closed before dispatching an OWS call with inline transport configuration', async () => {
    const dispatcher = { dispatch: vi.fn() };
    const unsafeWorkflow = {
      ...workflow,
      do: [
        {
          request: {
            call: 'http',
            with: { method: 'GET', endpoint: { uri: 'https://example.test' } },
          },
        },
      ],
    } as OwsWorkflow;

    await expect(
      executeOwsWorkflow({ workflow: unsafeWorkflow, bindings, variables: {}, dispatcher })
    ).rejects.toThrow("outside Restura's executable profile");
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('dispatches a binding-only HTTP call without exposing endpoint or headers', async () => {
    const dispatcher = { dispatch: vi.fn().mockResolvedValue({ status: 200 }) };
    const result = await executeOwsWorkflow({
      workflow: boundHttpWorkflow,
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
        },
      },
      variables: {},
      dispatcher,
    });

    expect(dispatcher.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        taskPath: '/do/0/request',
        call: 'http',
        method: 'GET',
        binding: { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
      })
    );
    expect(dispatcher.dispatch.mock.calls[0]?.[0]).not.toHaveProperty('endpoint');
    expect(dispatcher.dispatch.mock.calls[0]?.[0]).not.toHaveProperty('headers');
    expect(result).toMatchObject({ status: 'success', variables: { request: { status: 200 } } });
  });

  it('passes values created by earlier blocks as an immutable dispatch snapshot', async () => {
    const dispatcher = { dispatch: vi.fn().mockResolvedValue({ status: 200 }) };
    await executeOwsWorkflow({
      workflow: {
        ...boundHttpWorkflow,
        do: [
          { prepare: { set: { tenant: 'acme', attempt: 2 } } },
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
          '/do/1/request': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
        },
      },
      variables: { input: 'initial' },
      dispatcher,
    });

    expect(dispatcher.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: { input: 'initial', tenant: 'acme', attempt: 2 },
      })
    );
  });

  it('enforces task timeouts and reports them as failures', async () => {
    const result = await executeOwsWorkflow({
      workflow: {
        ...workflow,
        do: [{ slow: { wait: { milliseconds: 25 }, timeout: { after: { milliseconds: 1 } } } }],
      },
      bindings,
      variables: {},
      dispatcher: { dispatch: vi.fn() },
    });

    expect(result.status).toBe('failed');
    expect(result.steps).toMatchObject([
      { taskPath: '/do/0/slow', status: 'failed', error: 'OWS task timed out.' },
    ]);
  });

  it('enforces workflow timeouts and composes caller cancellation', async () => {
    const controller = new AbortController();
    const execution = executeOwsWorkflow({
      workflow: {
        ...workflow,
        timeout: { after: { milliseconds: 1 } },
        do: [{ slow: { wait: { milliseconds: 25 } } }],
      },
      bindings,
      variables: {},
      dispatcher: { dispatch: vi.fn() },
      signal: controller.signal,
    });

    const result = await execution;
    expect(result.status).toBe('failed');
    expect(result.steps).toMatchObject([
      { taskPath: '/do/0/slow', status: 'failed', error: 'OWS workflow timed out.' },
    ]);
  });

  it('reports caller cancellation as stopped rather than a timeout failure', async () => {
    const controller = new AbortController();
    const execution = executeOwsWorkflow({
      workflow: { ...workflow, do: [{ slow: { wait: { milliseconds: 25 } } }] },
      bindings,
      variables: {},
      dispatcher: { dispatch: vi.fn() },
      signal: controller.signal,
    });
    controller.abort();

    const result = await execution;
    expect(result.status).toBe('stopped');
    expect(result.steps).toMatchObject([
      { taskPath: '/do/0/slow', status: 'stopped', error: 'OWS workflow stopped.' },
    ]);
  });

  it('returns at a task deadline even if a dispatcher ignores AbortSignal', async () => {
    const result = await executeOwsWorkflow({
      workflow: {
        ...boundHttpWorkflow,
        do: [
          {
            request: {
              call: 'http',
              with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
              timeout: { after: { milliseconds: 1 } },
            },
          },
        ],
      },
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
        },
      },
      variables: {},
      dispatcher: { dispatch: vi.fn(() => new Promise(() => undefined)) },
    });

    expect(result).toMatchObject({
      status: 'failed',
      steps: [{ taskPath: '/do/0/request', status: 'failed', error: 'OWS task timed out.' }],
    });
  });

  it('rejects stale bindings before executing any task', async () => {
    const dispatcher = { dispatch: vi.fn() };

    await expect(
      executeOwsWorkflow({
        workflow,
        bindings: {
          version: 1,
          tasks: {
            '/do/99/removed': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
          },
        },
        variables: {},
        dispatcher,
      })
    ).rejects.toThrow('Workflow binding task path /do/99/removed does not exist');
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it('forgets the output of an earlier round when a later one skips the call', async () => {
    const seen: unknown[] = [];
    const call = {
      call: 'http',
      with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
    };
    const loop = {
      ...workflow,
      do: [
        {
          each: {
            for: { each: 'item', in: '${.items}' },
            do: [{ request: call }, { after: call }],
          },
        },
      ],
    } as OwsWorkflow;
    const saved = { kind: 'saved-request', call: 'http', resourceId: 'request-1' } as const;
    await executeOwsWorkflow({
      workflow: loop,
      bindings: {
        version: 1,
        tasks: { '/do/0/each/do/0/request': saved, '/do/0/each/do/1/after': saved },
      },
      variables: { items: [1, 2] },
      dispatcher: {
        dispatch: async ({ taskPath, variables, skip }) => {
          if (taskPath.endsWith('after')) seen.push(variables.request);
          else if (variables.item === 2) skip();
          return `answer ${String(variables.item)}`;
        },
      },
    });
    expect(seen).toEqual(['answer 1', undefined]);
  });

  it('records a call its dispatcher skips, without an output', async () => {
    const result = await executeOwsWorkflow({
      workflow: boundHttpWorkflow,
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
        },
      },
      variables: {},
      dispatcher: { dispatch: async ({ skip }) => skip() },
    });

    expect(result).toMatchObject({
      status: 'success',
      steps: [{ taskPath: '/do/0/request', status: 'skipped' }],
    });
    expect(result.variables).not.toHaveProperty('request');
  });

  it('applies an explicit execution cap to set and wait controls', async () => {
    const result = await executeOwsWorkflow({
      workflow: { ...workflow, do: [{ slow: { wait: { milliseconds: 25 } } }] },
      bindings,
      variables: {},
      timeoutMs: 1,
      dispatcher: { dispatch: vi.fn() },
    });

    expect(result).toMatchObject({
      status: 'failed',
      steps: [{ taskPath: '/do/0/slow', error: 'OWS workflow timed out.' }],
    });
  });

  it('executes guarded sequences, bounded array loops, catch paths, and workflow output', async () => {
    const result = await executeOwsWorkflow({
      workflow: {
        ...workflow,
        output: { as: { last: '${.last}', recovered: '${.recovered}' } },
        do: [
          { skipped: { if: '${.enabled}', set: { shouldNotAppear: true } } },
          {
            each: {
              for: { each: 'item', at: 'index', in: '${.items}' },
              do: [{ save: { set: { last: '${.item}' } } }],
            },
          },
          {
            recover: {
              try: [
                {
                  call: {
                    call: 'http',
                    with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
                  },
                },
              ],
              catch: { as: 'error', do: [{ fallback: { set: { recovered: true } } }] },
            },
          },
        ],
      },
      bindings: {
        version: 1,
        tasks: {
          '/do/2/recover/try/0/call': {
            kind: 'saved-request',
            call: 'http',
            resourceId: 'request-1',
          },
        },
      },
      variables: { enabled: false, items: ['first', 'last'] },
      dispatcher: { dispatch: vi.fn().mockRejectedValue(new Error('upstream failed')) },
    });

    expect(result.status).toBe('success');
    expect(result.variables).toMatchObject({ last: 'last', recovered: true });
    expect(result.variables).not.toHaveProperty('shouldNotAppear');
    expect(result.output).toEqual({ last: 'last', recovered: true });
    expect(result.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskPath: '/do/0/skipped', status: 'skipped' }),
        expect.objectContaining({ taskPath: '/do/2/recover', status: 'success' }),
      ])
    );
  });

  it('fails closed when a loop source is not an array or exceeds the iteration limit', async () => {
    const base = {
      ...workflow,
      do: [
        {
          each: {
            for: { each: 'item', in: '${.items}' },
            do: [{ save: { set: { last: '${.item}' } } }],
          },
        },
      ],
    } as OwsWorkflow;

    const nonArray = await executeOwsWorkflow({
      workflow: base,
      bindings,
      variables: { items: 'nope' },
      dispatcher: { dispatch: vi.fn() },
    });
    expect(nonArray).toMatchObject({ status: 'failed' });

    const oversized = await executeOwsWorkflow({
      workflow: base,
      bindings,
      variables: { items: Array.from({ length: 1001 }, (_, index) => index) },
      dispatcher: { dispatch: vi.fn() },
    });
    expect(oversized).toMatchObject({ status: 'failed' });
  });

  it('preserves pre-existing loop variables and runs nested do tasks', async () => {
    const result = await executeOwsWorkflow({
      workflow: {
        ...workflow,
        do: [
          {
            group: {
              do: [
                {
                  each: {
                    for: { each: 'item', in: '${.items}' },
                    do: [{ write: { set: { last: '${.item}' } } }],
                  },
                },
              ],
            },
          },
        ],
      },
      bindings,
      variables: { item: 'original', items: ['first', 'second'] },
      dispatcher: { dispatch: vi.fn() },
    });

    expect(result).toMatchObject({
      status: 'success',
      variables: { item: 'original', last: 'second' },
    });
  });

  it('reports unhandled dispatcher failures and validates a caller timeout cap', async () => {
    const failed = await executeOwsWorkflow({
      workflow: boundHttpWorkflow,
      bindings: {
        version: 1,
        tasks: {
          '/do/0/request': { kind: 'saved-request', call: 'http', resourceId: 'request-1' },
        },
      },
      variables: {},
      dispatcher: { dispatch: vi.fn().mockRejectedValue(new Error('upstream failed')) },
    });

    expect(failed.steps).toMatchObject([{ status: 'failed', error: 'upstream failed' }]);
    await expect(
      executeOwsWorkflow({
        workflow,
        bindings,
        variables: {},
        timeoutMs: 0,
        dispatcher: { dispatch: vi.fn() },
      })
    ).rejects.toThrow('timeout cap');
  });
});

describe('OWS executor: calls, limits and error paths', () => {
  const binding = { kind: 'saved-request', call: 'http', resourceId: 'request-1' } as const;
  const call = (timeout?: object) => ({
    call: 'http',
    with: { method: 'GET', endpoint: { uri: 'restura://saved-request' } },
    ...(timeout && { timeout }),
  });
  const run = (
    doc: object,
    options: Partial<Parameters<typeof executeOwsWorkflow>[0]> = {},
    boundPaths: string[] = []
  ) =>
    executeOwsWorkflow({
      workflow: { ...workflow, ...doc } as OwsWorkflow,
      bindings: { version: 1, tasks: Object.fromEntries(boundPaths.map((p) => [p, binding])) },
      variables: {},
      dispatcher: { dispatch: vi.fn() },
      ...options,
    });

  it.each([
    ['the task limit in minutes', { minutes: 1 }, undefined, 60_000],
    ['the task limit in hours', { hours: 2 }, undefined, 7_200_000],
    ['the task limit in days', { days: 1 }, undefined, 86_400_000],
    ['the caller cap without a task limit', undefined, 5_000, 5_000],
    ['the smaller one, the cap', { minutes: 1 }, 5_000, 5_000],
    ['the smaller one, the task limit', { seconds: 1 }, 5_000, 1_000],
    ['no limit at all', undefined, undefined, undefined],
  ])('gives a call %s', async (_name, after, timeoutMs, expected) => {
    const dispatch = vi.fn().mockResolvedValue('ok');
    const doc = { do: [{ request: call(after && { after }) }] };
    const result = await run(
      doc,
      { dispatcher: { dispatch }, ...(timeoutMs !== undefined && { timeoutMs }) },
      ['/do/0/request']
    );
    expect(result.status).toBe('success');
    expect(dispatch.mock.calls[0]?.[0].timeoutMs).toBe(expected);
  });

  it('stops at the document timeout when the caller cap is longer', async () => {
    const result = await run(
      { timeout: { after: { milliseconds: 5 } }, do: [{ pause: { wait: { seconds: 5 } } }] },
      { timeoutMs: 60_000 }
    );
    expect(result).toMatchObject({ status: 'failed', error: 'OWS workflow timed out.' });
  });

  it('lets a call write and remove workflow variables', async () => {
    const result = await run(
      { do: [{ request: call() }] },
      {
        variables: { old: 1 },
        dispatcher: {
          dispatch: async ({ assign }) => {
            assign({ old: undefined, token: 't' });
            return 'out';
          },
        },
      },
      ['/do/0/request']
    );
    expect(result.variables).toEqual({ token: 't', request: 'out' });
  });

  it.each([
    ['catches it under the default name', { catch: {} }, 'success', { error: { message: 'm' } }],
    ['fails the run without a catch', {}, 'failed', {}],
  ])('a failure inside try: %s', async (_name, extra, status, variables) => {
    const result = await run(
      { do: [{ guarded: { try: [{ request: call() }], ...extra } }] },
      { dispatcher: { dispatch: vi.fn().mockRejectedValue(new Error('m')) } },
      ['/do/0/guarded/try/0/request']
    );
    expect(result.status).toBe(status);
    expect(result.variables).toEqual(variables);
  });

  const slow = { wait: { seconds: 5 } };
  const limit = { after: { milliseconds: 5 } };
  const guarded = (step: object, extra: object = {}) => ({
    do: [
      {
        guarded: {
          try: [{ pause: step }],
          catch: { do: [{ saved: { set: { ok: true } } }] },
          ...extra,
        },
      },
    ],
  });

  it('catches a step that ran out of its own time', async () => {
    const result = await run(guarded({ ...slow, timeout: limit }));
    expect(result).toMatchObject({
      status: 'success',
      variables: { ok: true, error: { message: 'OWS task timed out.' } },
    });
  });

  it('does not catch the time limit of the whole block or workflow', async () => {
    const block = await run(guarded(slow, { timeout: limit }));
    expect(block).toMatchObject({ status: 'failed', error: 'OWS task timed out.', variables: {} });
    const whole = await run({ ...guarded(slow), timeout: limit });
    expect(whole).toMatchObject({
      status: 'failed',
      error: 'OWS workflow timed out.',
      variables: {},
    });
  });

  it('checks every call before the first step runs', async () => {
    const dispatch = vi.fn().mockResolvedValue({});
    const check = vi.fn(({ method }: { method: string }) => {
      if (method === 'DELETE') throw new Error('gone');
    });
    const onStep = vi.fn();
    const stale = { ...call(), with: { ...call().with, method: 'DELETE' } };
    const result = await run(
      { do: [{ first: call() }, { guarded: { try: [{ second: stale }], catch: { as: 'why' } } }] },
      { dispatcher: { dispatch, check }, onStep },
      ['/do/0/first', '/do/1/guarded/try/0/second']
    );
    expect(result).toMatchObject({
      status: 'failed',
      error: 'gone',
      steps: [{ taskPath: '/do/1/guarded/try/0/second', name: 'second', status: 'failed' }],
    });
    expect(onStep).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('gives a plain reason when the check throws something odd', async () => {
    const check = () => {
      throw 'boom';
    };
    const result = await run(
      { do: [{ first: call() }] },
      { dispatcher: { dispatch: vi.fn(), check } },
      ['/do/0/first']
    );
    expect(result.error).toBe('Unknown OWS execution error.');
  });

  it('refuses a value path it cannot read, before anything runs', async () => {
    await expect(
      run({ do: [{ pick: { set: { id: '${.list.items[first].id}' } } }] })
    ).rejects.toThrow('/do/0/pick/set/id: ${.list.items[first].id} is not a path');
  });

  it('reports a thrown value that is not an Error', async () => {
    const options = { dispatcher: { dispatch: vi.fn().mockRejectedValue('boom') } };
    const plain = await run({ do: [{ request: call() }] }, options, ['/do/0/request']);
    expect(plain).toMatchObject({ status: 'failed', error: 'Unknown OWS execution error.' });
    const caught = await run(
      { do: [{ guarded: { try: [{ request: call() }], catch: { as: 'why' } } }] },
      options,
      ['/do/0/guarded/try/0/request']
    );
    expect(caught.variables).toEqual({ why: { message: 'Unknown workflow error.' } });
  });

  it('stops between tasks once the caller cancels', async () => {
    const controller = new AbortController();
    const result = await run(
      { do: [{ one: { set: { one: 1 } } }, { two: { set: { two: 2 } } }] },
      { signal: controller.signal, onStep: () => controller.abort() }
    );
    expect(result).toMatchObject({ status: 'stopped', variables: { one: 1 } });
    expect(result.steps).toHaveLength(1);
  });

  it('restores an index variable the loop shadowed', async () => {
    const doc = {
      do: [
        {
          each: {
            for: { each: 'item', in: '${items}', at: 'i' },
            do: [{ keep: { set: { last: '${i}' } } }],
          },
        },
      ],
    };
    const result = await run(doc, { variables: { items: ['a', 'b'], i: 'mine' } });
    expect(result.variables).toEqual({ items: ['a', 'b'], i: 'mine', last: 1 });
  });

  it('fails a run that loops over too many tasks', async () => {
    const doc = {
      do: [
        {
          each: {
            for: { each: 'item', in: '${items}' },
            do: Array.from({ length: 11 }, (_, i) => ({ [`t${i}`]: { set: { n: i } } })),
          },
        },
      ],
    };
    const items = Array.from({ length: 1000 }, (_, i) => i);
    const result = await run(doc, { variables: { items } });
    expect(result.status).toBe('failed');
    expect(result.error).toContain('10000 task execution limit');
  });
});
