import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_OWS_EXECUTED_TASKS } from '../../ows/executor';
import type { ArazzoDocument, ArazzoStep, ArazzoWorkflow } from '../document';
import {
  type ArazzoDispatcher,
  type ArazzoExecutionStep,
  type ArazzoExecutorOptions,
  executeArazzoWorkflow,
  MAX_ARAZZO_WORKFLOW_DEPTH,
} from '../executor';
import { createInMemoryMessageBus } from '../memory-bus';
import type { ArazzoMessage } from '../messages';
import { fakeHttp, json, loadSources } from './helpers';

const petSources = loadSources({
  'pet-coupons': { file: 'pet-coupons.openapi.yaml', type: 'openapi' },
});
const asyncSources = loadSources({
  asyncOrderApi: { file: 'async-order.asyncapi.yaml', type: 'asyncapi' },
});
const overrides = { 'pet-coupons': 'http://pets.test/api/v3' };

function dispatcherFrom(partial: Partial<ArazzoDispatcher>): ArazzoDispatcher {
  return {
    http: partial.http ?? (async () => json(200, {})),
    send: partial.send ?? (async () => undefined),
    subscribe:
      partial.subscribe ??
      (async () => {
        throw new Error('no subscriptions');
      }),
  };
}

function petDoc(steps: ArazzoStep[], extra: Partial<ArazzoWorkflow> = {}): ArazzoDocument {
  return {
    arazzo: '1.0.1',
    info: { title: 't', version: '1' },
    sourceDescriptions: [{ name: 'pet-coupons', url: './pet-coupons.openapi.yaml' }],
    workflows: [{ workflowId: 'flow', steps, ...extra }],
  };
}

function asyncDoc(steps: ArazzoStep[], extra: Partial<ArazzoWorkflow> = {}): ArazzoDocument {
  return {
    arazzo: '1.1.0',
    info: { title: 't', version: '1' },
    sourceDescriptions: [
      { name: 'asyncOrderApi', url: './async-order.asyncapi.yaml', type: 'asyncapi' },
    ],
    workflows: [{ workflowId: 'flow', steps, ...extra }],
  };
}

const getPet = (stepId: string, extra: Partial<ArazzoStep> = {}): ArazzoStep => ({
  stepId,
  operationId: 'getPetById',
  parameters: [{ name: 'petId', in: 'path', value: 1 }],
  successCriteria: [{ condition: '$statusCode == 200' }],
  ...extra,
});

const sendStep = (extra: Partial<ArazzoStep> = {}): ArazzoStep => ({
  stepId: 'send',
  operationId: '$sourceDescriptions.asyncOrderApi.placeOrder',
  action: 'send',
  ...extra,
});

const receiveStep = (extra: Partial<ArazzoStep> = {}): ArazzoStep => ({
  stepId: 'receive',
  operationId: '$sourceDescriptions.asyncOrderApi.confirmOrder',
  action: 'receive',
  ...extra,
});

function run(
  options: Partial<ArazzoExecutorOptions> & Pick<ArazzoExecutorOptions, 'document'>
): ReturnType<typeof executeArazzoWorkflow> {
  return executeArazzoWorkflow({
    sources: petSources,
    inputs: {},
    workflowId: 'flow',
    serverOverrides: overrides,
    dispatcher: dispatcherFrom({}),
    ...options,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('Arazzo executor: up-front checks', () => {
  it('fails for an unknown workflow id', async () => {
    const result = await run({ document: petDoc([getPet('a')]), workflowId: 'nope' });
    expect(result).toMatchObject({
      status: 'failed',
      error: "Workflow 'nope' does not exist.",
      steps: [],
    });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects a timeout cap of %s',
    async (timeoutMs) => {
      const result = await run({ document: petDoc([getPet('a')]), timeoutMs });
      expect(result.error).toBe('Arazzo execution timeout cap must be a positive finite number.');
    }
  );

  it('exposes $self and untyped source descriptions to expressions', async () => {
    const document = petDoc([getPet('a')], {
      outputs: { self: '$self', url: '$sourceDescriptions.pet-coupons.url' },
    });
    document.arazzo = '1.1.0';
    document.$self = 'https://docs.test/flow.arazzo.yaml';
    const result = await run({ document });
    expect(result.status).toBe('success');
    expect(result.outputs).toEqual({
      self: 'https://docs.test/flow.arazzo.yaml',
      url: './pet-coupons.openapi.yaml',
    });
  });
});

describe('Arazzo executor: nesting and dependencies', () => {
  it('fails when sub-workflows nest deeper than the limit', async () => {
    const document = petDoc([{ stepId: 's0', workflowId: 'w1' }]);
    for (let level = 1; level <= MAX_ARAZZO_WORKFLOW_DEPTH; level += 1) {
      document.workflows.push({
        workflowId: `w${level}`,
        steps: [{ stepId: `s${level}`, workflowId: `w${level + 1}` }],
      });
    }
    document.workflows.push({
      workflowId: `w${MAX_ARAZZO_WORKFLOW_DEPTH + 1}`,
      steps: [getPet('leaf')],
    });
    const result = await run({ document });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/Step 's0' failed/);
    expect(result.steps.at(-1)?.stepId).toBe('s0');
    expect(result.steps[0]?.error).toBe(
      `Workflows nest deeper than ${MAX_ARAZZO_WORKFLOW_DEPTH} levels.`
    );
  });

  it('fails the workflow when a dependency fails', async () => {
    const document = petDoc([getPet('main')], { dependsOn: ['setup'] });
    document.workflows.push({ workflowId: 'setup', steps: [getPet('prepare')] });
    const http = fakeHttp([() => json(500, {})]);
    const result = await run({ document, dispatcher: dispatcherFrom(http) });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/^Dependency 'setup' failed: Step 'prepare' failed/);
    expect(http.calls).toHaveLength(1);
  });

  it('reports a failed sub-workflow and its status code to the parent step', async () => {
    const document = petDoc([
      {
        stepId: 'call',
        workflowId: 'sub',
        successCriteria: [{ condition: '$statusCode == 404' }],
        onFailure: [{ name: 'end', type: 'end' }],
      },
    ]);
    document.workflows.push({ workflowId: 'sub', steps: [getPet('inner')] });
    const http = fakeHttp([() => json(404, {})]);
    const result = await run({ document, dispatcher: dispatcherFrom(http) });
    expect(result.status).toBe('failed');
    const call = result.steps.find((step) => step.stepId === 'call');
    expect(call).toMatchObject({ kind: 'workflow', status: 'failed' });
    expect(call?.error).toMatch(/Step 'inner' failed/);
  });

  it('runs a sub-workflow without HTTP steps, so no status code reaches the parent', async () => {
    const document = asyncDoc([
      {
        stepId: 'call',
        workflowId: 'sub',
        successCriteria: [{ condition: '$statusCode == 200' }],
      },
    ]);
    document.workflows.push({ workflowId: 'sub', steps: [sendStep()] });
    const result = await run({ document, sources: asyncSources });
    expect(result.status).toBe('failed');
    expect(result.steps.map((step) => `${step.stepId}:${step.status}`)).toEqual([
      'send:success',
      'call:failed',
    ]);
  });
});

describe('Arazzo executor: step failures and actions', () => {
  it('turns a non-Error thrown by the dispatcher into the step error', async () => {
    const result = await run({
      document: petDoc([getPet('a')]),
      dispatcher: dispatcherFrom({
        http: () => Promise.reject('socket closed'),
      }),
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error).toBe('socket closed');
  });

  it('skips failure actions whose criteria do not match and retries once by default', async () => {
    const http = fakeHttp([() => json(500, {})]);
    const result = await run({
      document: petDoc([
        getPet('a', {
          onFailure: [
            {
              name: 'never',
              type: 'goto',
              stepId: 'b',
              criteria: [{ condition: '$statusCode == 418' }],
            },
            { name: 'once', type: 'retry' },
          ],
        }),
        getPet('b'),
      ]),
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('failed');
    expect(result.steps.map((step) => `${step.stepId}#${step.attempt}`)).toEqual(['a#1', 'a#2']);
    expect(http.calls).toHaveLength(2);
  });

  it('ends successfully through an end action after a message step, with no status code', async () => {
    const result = await run({
      document: asyncDoc([
        sendStep({ onSuccess: [{ name: 'done', type: 'end' }] }),
        sendStep({ stepId: 'never' }),
      ]),
      sources: asyncSources,
    });
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.stepId)).toEqual(['send']);
  });

  it('enforces the global step execution limit on an endless goto loop', async () => {
    const http = fakeHttp([() => json(200, {})]);
    const result = await run({
      document: petDoc([
        getPet('loop', { onSuccess: [{ name: 'again', type: 'goto', stepId: 'loop' }] }),
      ]),
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('failed');
    expect(result.error).toBe(
      `Arazzo workflow exceeded the ${MAX_OWS_EXECUTED_TASKS} step execution limit.`
    );
    expect(result.steps).toHaveLength(MAX_OWS_EXECUTED_TASKS);
  });
});

describe('Arazzo executor: stop and timeout', () => {
  it('stops between steps when the caller aborts', async () => {
    const controller = new AbortController();
    const http = fakeHttp([() => json(200, {})]);
    const result = await run({
      document: petDoc([getPet('a'), getPet('b')]),
      dispatcher: dispatcherFrom(http),
      signal: controller.signal,
      onStep: () => controller.abort(),
    });
    expect(result.status).toBe('stopped');
    expect(result.steps.map((step) => step.stepId)).toEqual(['a']);
    expect(http.calls).toHaveLength(1);
  });

  it('records the running step as failed when the workflow timeout fires', async () => {
    vi.useFakeTimers();
    const seen: ArazzoExecutionStep[] = [];
    const pending = run({
      document: petDoc([getPet('slow')]),
      timeoutMs: 100,
      onStep: (step) => seen.push(step),
      dispatcher: dispatcherFrom({ http: () => new Promise(() => {}) }),
    });
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result).toMatchObject({ status: 'failed', error: 'Arazzo workflow timed out.' });
    expect(seen).toEqual([
      expect.objectContaining({
        stepId: 'slow',
        status: 'failed',
        error: 'Arazzo workflow timed out.',
      }),
    ]);
  });

  it('reports a non-Error failure outside any step as text', async () => {
    const result = await run({
      document: asyncDoc([receiveStep()]),
      sources: asyncSources,
      dispatcher: dispatcherFrom({ subscribe: () => Promise.reject('broker refused') }),
    });
    expect(result).toMatchObject({ status: 'failed', error: 'broker refused', steps: [] });
  });
});

describe('Arazzo executor: message steps', () => {
  it('sends header parameters, stringifies non-strings and skips other locations', async () => {
    const send = vi.fn(async () => undefined);
    const result = await run({
      document: asyncDoc([
        sendStep({
          parameters: [
            { name: 'plain', in: 'header', value: 'v' },
            { name: 'implicit', value: 5 },
            { name: 'object', in: 'header', value: { a: 1 } },
            { name: 'missing', in: 'header', value: '$inputs.none' },
            { name: 'channel', in: 'path', value: 'x' },
          ],
        }),
      ]),
      sources: asyncSources,
      dispatcher: dispatcherFrom({ send }),
    });
    expect(result.status).toBe('success');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ address: 'orders.requests' }),
      { headers: { plain: 'v', implicit: '5', object: '{"a":1}' }, payload: null },
      expect.anything()
    );
    expect(result.steps[0]?.message).toEqual({
      protocol: 'kafka',
      address: 'orders.requests',
      headers: { plain: 'v', implicit: '5', object: '{"a":1}' },
      payload: null,
    });
  });

  it('receives the first message that meets the success criteria when no correlationId is set', async () => {
    const bus = createInMemoryMessageBus();
    const result = await run({
      document: asyncDoc([
        sendStep({
          requestBody: { payload: { status: 'confirmed', orderId: 'o-9' } },
        }),
        receiveStep({
          successCriteria: [{ condition: "$message.payload.status == 'confirmed'" }],
          outputs: { orderId: '$message.payload.orderId' },
        }),
      ]),
      sources: asyncSources,
      dispatcher: dispatcherFrom({
        send: async (_target, message: ArazzoMessage) => {
          bus.publish('kafka', 'orders.confirmations', {
            headers: {},
            payload: { status: 'pending', orderId: 'o-1' },
          });
          bus.publish('kafka', 'orders.confirmations', message);
        },
        subscribe: (target) => bus.subscribe(target),
      }),
    });
    expect(result.error).toBeUndefined();
    expect(result.steps[1]).toMatchObject({
      kind: 'receive',
      outputs: { orderId: 'o-9' },
      message: { address: 'orders.confirmations', payload: { orderId: 'o-9' } },
    });
  });

  it('waits the default receive timeout when the step sets none', async () => {
    vi.useFakeTimers();
    const bus = createInMemoryMessageBus();
    const pending = run({
      document: asyncDoc([receiveStep()]),
      sources: asyncSources,
      dispatcher: dispatcherFrom({ subscribe: (target) => bus.subscribe(target) }),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await pending;
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error).toBe('No matching message arrived within 30000 ms.');
  });
});
