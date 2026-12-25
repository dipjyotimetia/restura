import { describe, expect, it, vi } from 'vitest';
import type { ArazzoAction, ArazzoDocument, ArazzoStep } from '../document';
import {
  type ArazzoDispatcher,
  type ArazzoExecutorOptions,
  executeArazzoWorkflow,
} from '../executor';
import { createInMemoryMessageBus } from '../memory-bus';
import { createBufferedSubscription, MAX_BUFFERED_MESSAGES } from '../messages';
import type { ArazzoLoadedSource } from '../sources';
import { fakeHttp, json, loadFixture, loadSources, petCouponsRunnable } from './helpers';

const petSources = loadSources({
  'pet-coupons': { file: 'pet-coupons.openapi.yaml', type: 'openapi' },
});
const overrides = { 'pet-coupons': 'http://pets.test/api/v3' };

function petRoutes() {
  return fakeHttp([
    (call, url) =>
      call.method === 'GET' && url.pathname.endsWith('/pet/findByTags')
        ? json(200, [{ id: 7, tags: url.searchParams.getAll('pet_tags') }])
        : undefined,
    (call, url) =>
      call.method === 'GET' && url.pathname.endsWith('/pet/findByStatus')
        ? json(200, [{ id: 8 }])
        : undefined,
    (call, url) =>
      call.method === 'GET' && /\/pet\/7\/coupons$/.test(url.pathname)
        ? json(200, { couponCode: 'SAVE10' })
        : undefined,
    (call, url) =>
      call.method === 'POST' && url.pathname.endsWith('/store/order')
        ? json(200, { id: 99, ...JSON.parse(call.body ?? '{}') })
        : undefined,
  ]);
}

function dispatcherFrom(partial: Partial<ArazzoDispatcher>): ArazzoDispatcher {
  return {
    http: partial.http ?? (async () => json(500, {})),
    send: partial.send ?? (async () => undefined),
    subscribe:
      partial.subscribe ??
      (async () => {
        throw new Error('no subscriptions');
      }),
  };
}

function run(
  options: Partial<ArazzoExecutorOptions> &
    Pick<ArazzoExecutorOptions, 'document' | 'workflowId' | 'dispatcher'>
) {
  return executeArazzoWorkflow({
    sources: petSources,
    inputs: {},
    serverOverrides: overrides,
    ...options,
  });
}

describe('Arazzo executor: specification examples', () => {
  it('runs pet-coupons apply-coupon through a sub-workflow', async () => {
    const http = petRoutes();
    const result = await run({
      document: petCouponsRunnable(),
      workflowId: 'apply-coupon',
      inputs: { my_pet_tags: ['puppy', 'dalmatian'] },
      dispatcher: dispatcherFrom(http),
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe('success');
    expect(result.outputs).toEqual({ apply_coupon_pet_order_id: 99 });
    expect(http.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET http://pets.test/api/v3/pet/findByTags?pet_tags=puppy&pet_tags=dalmatian',
      'GET http://pets.test/api/v3/pet/7/coupons',
      'POST http://pets.test/api/v3/store/order',
    ]);
    expect(JSON.parse(http.calls[2]?.body ?? '')).toEqual({
      petId: 7,
      couponCode: 'SAVE10',
      status: 'placed',
      complete: false,
    });
    expect(http.calls[2]?.headers['Content-Type']).toBe('application/json');
    expect(
      result.steps.map((step) => `${step.workflowId}/${step.stepId}:${step.kind}:${step.depth}`)
    ).toEqual([
      'apply-coupon/find-pet:http:0',
      'apply-coupon/find-coupons:http:0',
      'place-order/place-order:http:1',
      'apply-coupon/place-order:workflow:0',
    ]);
  });

  it('runs buy-available-pet with reusable parameters and value overrides', async () => {
    const http = petRoutes();
    const result = await run({
      document: loadFixture('pet-coupons.arazzo.yaml'),
      workflowId: 'buy-available-pet',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('success');
    expect(result.outputs).toEqual({ buy_pet_order_id: 99 });
    expect(http.calls[0]?.url).toBe(
      'http://pets.test/api/v3/pet/findByStatus?status=available&page=1&pageSize=10'
    );
  });

  it('runs LoginAndRetrievePets with operationPath and response headers', async () => {
    const http = fakeHttp([
      (_call, url) =>
        url.pathname.endsWith('/user/login')
          ? {
              statusCode: 200,
              headers: {
                'content-type': 'text/plain',
                'X-Expires-After': '2030-01-01',
                'X-Rate-Limit': '5',
              },
              body: 'token-xyz',
            }
          : undefined,
      (call, url) =>
        url.pathname.endsWith('/pet/findByStatus') && call.headers.Authorization === 'token-xyz'
          ? json(200, [{ id: 1 }])
          : undefined,
    ]);
    const result = await executeArazzoWorkflow({
      document: loadFixture('LoginAndRetrievePets.arazzo.yaml'),
      sources: {
        petStoreDescription: loadSources({
          p: { file: 'petstore-login.openapi.yaml', type: 'openapi' },
        }).p as ArazzoLoadedSource,
      },
      workflowId: 'loginUserRetrievePet',
      inputs: { username: 'ada', password: 'secret' },
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('success');
    expect(result.outputs).toEqual({ available: [{ id: 1 }] });
    expect(http.calls[0]?.url).toBe(
      'https://petstore.example.test/api/v3/user/login?username=ada&password=secret'
    );
    expect(result.steps[0]?.outputs).toEqual({
      tokenExpires: '2030-01-01',
      rateLimit: '5',
      sessionToken: 'token-xyz',
    });
  });

  it('runs the 1.1 async order example over an in-memory bus with correlation', async () => {
    const bus = createInMemoryMessageBus();
    const send = vi.fn(async (target, message) => {
      await bus.send(target, message);
      // The order service confirms on another channel; an unrelated confirmation arrives first.
      bus.publish('kafka', 'orders.confirmations', {
        headers: { requestId: 'someone-else' },
        payload: { orderId: 'x', status: 'confirmed' },
      });
      bus.publish('kafka', 'orders.confirmations', {
        headers: { requestId: message.headers.requestId },
        payload: { orderId: 'o-1', status: 'confirmed' },
      });
    });
    const result = await executeArazzoWorkflow({
      document: loadFixture('async-order.arazzo.yaml'),
      sources: loadSources({
        asyncOrderApi: { file: 'async-order.asyncapi.yaml', type: 'asyncapi' },
      }),
      workflowId: 'placeAndConfirmOrder',
      inputs: { correlationId: 'req-1', productDetails: { productId: 'p-1', quantity: 2 } },
      dispatcher: dispatcherFrom({ send, subscribe: (target) => bus.subscribe(target) }),
    });
    expect(result.error).toBeUndefined();
    expect(result.outputs).toEqual({ orderId: 'o-1' });
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      protocol: 'kafka',
      address: 'orders.requests',
      serverUrl: 'kafka://localhost:9092',
    });
    expect(send.mock.calls[0]?.[1]).toEqual({
      headers: { requestId: 'req-1' },
      payload: { productId: 'p-1', quantity: 2 },
    });
    expect(result.steps.map((step) => step.kind)).toEqual(['send', 'receive']);
  });

  it('fails a receive step that times out', async () => {
    const bus = createInMemoryMessageBus();
    const document = loadFixture('async-order.arazzo.yaml');
    (document.workflows[0]?.steps[1] as ArazzoStep).timeout = 20;
    const result = await executeArazzoWorkflow({
      document,
      sources: loadSources({
        asyncOrderApi: { file: 'async-order.asyncapi.yaml', type: 'asyncapi' },
      }),
      workflowId: 'placeAndConfirmOrder',
      inputs: { correlationId: 'req-1', productDetails: { productId: 'p-1', quantity: 2 } },
      dispatcher: dispatcherFrom({
        send: (t, m) => bus.send(t, m),
        subscribe: (target) => bus.subscribe(target),
      }),
    });
    expect(result.status).toBe('failed');
    expect(result.steps[1]).toMatchObject({
      stepId: 'confirmOrder',
      status: 'failed',
      error: expect.stringMatching(/within 20 ms/),
    });
  });

  it('runs HTTP → Kafka receive → MQTT send end to end on fake brokers', async () => {
    const bus = createInMemoryMessageBus();
    const http = fakeHttp([
      (call) => {
        const body = JSON.parse(call.body ?? '{}') as { sku: string; quantity: number };
        // The shop emits its event as a side effect of the HTTP call.
        setTimeout(
          () =>
            bus.publish('kafka', 'shop.orders.created', {
              headers: {},
              payload: { orderId: 'ord-7', status: 'created', total: body.quantity * 5 },
            }),
          5
        );
        return json(201, { orderId: 'ord-7' });
      },
    ]);
    const result = await executeArazzoWorkflow({
      document: loadFixture('cross-protocol.arazzo.yaml'),
      sources: loadSources({
        shopApi: { file: 'shop.openapi.yaml', type: 'openapi' },
        shopEvents: { file: 'shop-events.asyncapi.yaml', type: 'asyncapi' },
      }),
      workflowId: 'orderToShipment',
      inputs: { sku: 'SKU-1', quantity: 3 },
      dispatcher: dispatcherFrom({
        http: http.http,
        send: (t, m) => bus.send(t, m),
        subscribe: (t) => bus.subscribe(t),
      }),
    });
    expect(result.error).toBeUndefined();
    expect(result.outputs).toEqual({ orderId: 'ord-7', total: 15 });
    const shipment = bus.sent.find((entry) => entry.protocol === 'mqtt');
    expect(shipment).toEqual({
      protocol: 'mqtt',
      address: 'shop/shipments/requested',
      message: {
        headers: { 'x-order-id': 'ord-7' },
        payload: { orderId: 'ord-7', sku: 'SKU-1', total: 15 },
      },
    });
  });
});

describe('Arazzo executor: review regressions', () => {
  const crossSources = () =>
    loadSources({
      shopApi: { file: 'shop.openapi.yaml', type: 'openapi' },
      shopEvents: { file: 'shop-events.asyncapi.yaml', type: 'asyncapi' },
    });

  it('runs a dependency shared by sub-workflows only once', async () => {
    const http = fakeHttp([() => json(200, {})]);
    const document = inline(
      [
        { stepId: 'first', workflowId: 'sub' },
        { stepId: 'second', workflowId: 'sub' },
      ],
      { dependsOn: ['setup'] }
    );
    document.workflows.push(
      { workflowId: 'setup', steps: [getPet('prepare')] },
      { workflowId: 'sub', dependsOn: ['setup'], steps: [getPet('work')] }
    );
    const result = await run({ document, workflowId: 'flow', dispatcher: dispatcherFrom(http) });
    expect(result.status).toBe('success');
    expect(result.steps.filter((step) => step.stepId === 'prepare')).toHaveLength(1);
  });

  it('fails a correlated receive whose correlation value is missing instead of taking any message', async () => {
    const bus = createInMemoryMessageBus();
    const http = fakeHttp([
      () => {
        setTimeout(
          () =>
            bus.publish('kafka', 'shop.orders.created', {
              headers: {},
              payload: { orderId: 'someone-else', status: 'CREATED', total: 1 },
            }),
          5
        );
        return json(201, {}); // no orderId, so correlationId resolves to nothing
      },
    ]);
    const result = await executeArazzoWorkflow({
      document: loadFixture('cross-protocol.arazzo.yaml'),
      sources: crossSources(),
      workflowId: 'orderToShipment',
      inputs: { sku: 'S' },
      dispatcher: dispatcherFrom({
        http: http.http,
        send: (t, m) => bus.send(t, m),
        subscribe: (t) => bus.subscribe(t),
      }),
    });
    expect(result.status).toBe('failed');
    expect(result.steps.find((step) => step.stepId === 'orderCreated')?.error).toMatch(
      /resolved to no value/
    );
    expect(bus.sent).toEqual([]);
  });

  it('stops while a subscription is still opening and closes it when it opens late', async () => {
    const close = vi.fn(async () => undefined);
    let open: (() => void) | undefined;
    const controller = new AbortController();
    const pending = executeArazzoWorkflow({
      document: loadFixture('cross-protocol.arazzo.yaml'),
      sources: crossSources(),
      workflowId: 'orderToShipment',
      inputs: { sku: 'S' },
      signal: controller.signal,
      dispatcher: dispatcherFrom({
        subscribe: () =>
          new Promise((resolve) => {
            open = () => resolve({ next: () => new Promise(() => {}), close });
          }),
      }),
    });
    setTimeout(() => controller.abort(), 5);
    expect((await pending).status).toBe('stopped');
    open?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(close).toHaveBeenCalled();
  });
});

function inline(
  steps: ArazzoStep[],
  extra: Partial<ArazzoDocument['workflows'][number]> = {}
): ArazzoDocument {
  return {
    arazzo: '1.0.1',
    info: { title: 't', version: '1' },
    sourceDescriptions: [
      { name: 'pet-coupons', url: './pet-coupons.openapi.yaml', type: 'openapi' },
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

describe('Arazzo executor: control flow', () => {
  it('follows goto and end success actions in order of their criteria', async () => {
    const http = fakeHttp([() => json(200, { kind: 'cat' })]);
    const result = await run({
      document: inline([
        getPet('first', {
          onSuccess: [
            {
              name: 'dog',
              type: 'goto',
              stepId: 'third',
              criteria: [{ condition: "$response.body.kind == 'dog'" }],
            },
            {
              name: 'cat',
              type: 'goto',
              stepId: 'fourth',
              criteria: [{ condition: "$response.body.kind == 'cat'" }],
            },
          ],
        }),
        getPet('second'),
        getPet('third'),
        getPet('fourth', { onSuccess: [{ name: 'stop', type: 'end' }] }),
        getPet('fifth'),
      ]),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.stepId)).toEqual(['first', 'fourth']);
  });

  it('retries up to retryLimit, honouring Retry-After, then runs the next failure action', async () => {
    let attempts = 0;
    const http = fakeHttp([
      () => {
        attempts += 1;
        return json(503, {}, { 'Retry-After': '0' });
      },
    ]);
    const result = await run({
      document: inline([
        getPet('flaky', {
          onFailure: [
            {
              name: 'again',
              type: 'retry',
              retryAfter: 60,
              retryLimit: 2,
              criteria: [{ condition: '$statusCode == 503' }],
            },
            { name: 'recover', type: 'goto', stepId: 'fallback' },
          ],
        }),
        getPet('skipped'),
        getPet('fallback', { successCriteria: [{ condition: '$statusCode == 503' }] }),
      ]),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(attempts).toBe(4);
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => `${step.stepId}#${step.attempt}:${step.status}`)).toEqual([
      'flaky#1:failed',
      'flaky#2:failed',
      'flaky#3:failed',
      'fallback#1:success',
    ]);
    expect(result.steps.map((step) => step.recovered)).toEqual([true, true, true, undefined]);
  });

  it('needs a 2xx for an HTTP step that states no success criteria', async () => {
    const bare = (extra: Partial<ArazzoStep> = {}) => ({
      ...getPet('one', extra),
      successCriteria: undefined,
    });
    const runBare = (step: ArazzoStep) =>
      run({
        document: inline([step]),
        workflowId: 'flow',
        dispatcher: dispatcherFrom(fakeHttp([() => json(404, {})])),
      });
    const plain = await runBare(bare());
    expect(plain.status).toBe('failed');
    expect(plain.error).toBe(
      "Step 'one' failed: HTTP 404. A step without successCriteria needs a status from 200 to 299."
    );
    // An unconditional success action does not say that a 404 is wanted...
    const always = await runBare(bare({ onSuccess: [{ name: 'stop', type: 'end' }] }));
    expect(always.status).toBe('failed');
    // ...one for exactly this status does.
    const wanted = await runBare(
      bare({
        onSuccess: [{ name: 'none', type: 'end', criteria: [{ condition: '$statusCode == 404' }] }],
      })
    );
    expect(wanted.status).toBe('success');
  });

  it.each(['component', 'workflow'])('counts a %s success action for a status', async (from) => {
    const action = { name: 'none', type: 'end', criteria: [{ condition: '$statusCode == 404' }] };
    const entries = [{ reference: '$components.successActions.none' }];
    const document = inline([
      {
        ...getPet('one', from === 'component' ? { onSuccess: entries } : {}),
        successCriteria: undefined,
      },
      getPet('two'),
    ]);
    document.components = { successActions: { none: action as ArazzoAction } };
    if (from === 'workflow') Object.assign(document.workflows[0]!, { successActions: entries });
    const http = fakeHttp([() => json(404, {})]);
    const result = await run({ document, workflowId: 'flow', dispatcher: dispatcherFrom(http) });
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.stepId)).toEqual(['one']);
  });

  it('marks what failed inside a sub-workflow as recovered when its caller goes on', async () => {
    const http = fakeHttp([
      (_c, url) => (url.pathname.endsWith('/pet/2') ? json(200, {}) : json(500, {})),
    ]);
    const document = inline([
      {
        stepId: 'sub',
        workflowId: 'inner',
        onFailure: [{ name: 'go', type: 'goto', stepId: 'after' }],
      } as ArazzoStep,
      getPet('after', { parameters: [{ name: 'petId', in: 'path', value: 2 }] }),
    ]);
    document.workflows.push({ workflowId: 'inner', steps: [getPet('broken')] });
    const result = await run({ document, workflowId: 'flow', dispatcher: dispatcherFrom(http) });
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => [step.stepId, step.status, step.recovered])).toEqual([
      ['broken', 'failed', true],
      ['sub', 'failed', true],
      ['after', 'success', undefined],
    ]);
  });

  it('fails the workflow when a step fails with no failure action, and keeps outputs computed so far', async () => {
    const http = fakeHttp([() => json(404, {})]);
    const result = await run({
      document: inline([getPet('one'), getPet('two')]),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/Step 'one' failed: Criterion not met/);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.recovered).toBeUndefined();
  });

  it('applies workflow-level failure actions that steps cannot remove', async () => {
    const http = fakeHttp([
      (_c, url) => (url.pathname.endsWith('/pet/2') ? json(200, {}) : json(500, {})),
    ]);
    const result = await run({
      document: inline(
        [
          getPet('one'),
          getPet('two'),
          getPet('target', { parameters: [{ name: 'petId', in: 'path', value: 2 }] }),
        ],
        { failureActions: [{ name: 'jump', type: 'goto', stepId: 'target' }] }
      ),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('success');
    expect(result.steps.map((step) => step.stepId)).toEqual(['one', 'target']);
  });

  it('enforces step dependsOn', async () => {
    const http = fakeHttp([() => json(200, {})]);
    const result = await run({
      document: inline([getPet('a', { dependsOn: ['b'] }), getPet('b')]),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('failed');
    expect(result.steps[0]?.error).toMatch(/'b' must complete before 'a'/);
  });

  it('runs workflow dependsOn first, once', async () => {
    const http = fakeHttp([() => json(200, {})]);
    const document = inline([getPet('main')], { dependsOn: ['setup'] });
    document.workflows.push({ workflowId: 'setup', steps: [getPet('prepare')] });
    const result = await run({ document, workflowId: 'flow', dispatcher: dispatcherFrom(http) });
    expect(result.steps.map((step) => `${step.workflowId}/${step.stepId}`)).toEqual([
      'setup/prepare',
      'flow/main',
    ]);
  });

  it('uses the defaults of the inputs schema', async () => {
    const document = petCouponsRunnable();
    const workflow = document.workflows.find((w) => w.workflowId === 'apply-coupon');
    if (!workflow) throw new Error('no workflow');
    workflow.inputs = {
      type: 'object',
      required: ['my_pet_tags'],
      properties: { my_pet_tags: { type: 'array', default: ['puppy', 'old dog'] } },
    };
    const http = petRoutes();
    const result = await run({
      document,
      workflowId: 'apply-coupon',
      inputs: {},
      dispatcher: dispatcherFrom(http),
    });
    expect(result.error).toBeUndefined();
    const search = http.calls.find((call) => call.url.includes('findByTags'))?.url ?? '';
    expect(new URL(search).searchParams.getAll('pet_tags')).toEqual(['puppy', 'old dog']);
  });

  it('rejects inputs that do not match the schema', async () => {
    const result = await run({
      document: petCouponsRunnable(),
      workflowId: 'apply-coupon',
      inputs: { my_pet_tags: 'not-an-array' },
      dispatcher: dispatcherFrom(petRoutes()),
    });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/Inputs do not match/);
  });

  it('refuses to run a workflow with blocking validation errors', async () => {
    const http = fakeHttp([() => json(200, {})]);
    const result = await run({
      document: inline([
        getPet('one', { parameters: [{ name: 'q', in: 'querystring', value: 'a' }] }),
      ]),
      workflowId: 'flow',
      dispatcher: dispatcherFrom(http),
    });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/cannot run: .*querystring/);
    expect(http.calls).toHaveLength(0);
  });

  it('fails a step that exceeds its timeout, and stops on abort', async () => {
    const slow = dispatcherFrom({
      http: (call) =>
        new Promise((resolve) => {
          const t = setTimeout(() => resolve(json(200, {})), 1000);
          call.signal.addEventListener('abort', () => clearTimeout(t));
        }),
    });
    const timedOut = await run({
      document: inline([getPet('slow', { timeout: 10 })]),
      workflowId: 'flow',
      dispatcher: slow,
    });
    expect(timedOut.status).toBe('failed');
    expect(timedOut.steps[0]?.error).toMatch(/timed out after 10 ms/);

    const controller = new AbortController();
    const pending = run({
      document: inline([getPet('slow')]),
      workflowId: 'flow',
      dispatcher: slow,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 5);
    const stopped = await pending;
    expect(stopped.status).toBe('stopped');
  });

  it('surfaces a dispatcher that cannot subscribe as a failed run', async () => {
    const result = await executeArazzoWorkflow({
      document: loadFixture('async-order.arazzo.yaml'),
      sources: loadSources({
        asyncOrderApi: { file: 'async-order.asyncapi.yaml', type: 'asyncapi' },
      }),
      workflowId: 'placeAndConfirmOrder',
      inputs: { correlationId: 'r', productDetails: { productId: 'p', quantity: 1 } },
      dispatcher: dispatcherFrom({
        subscribe: async () => {
          throw new Error('Message steps run in the Restura CLI.');
        },
      }),
    });
    expect(result).toMatchObject({
      status: 'failed',
      error: 'Message steps run in the Restura CLI.',
    });
  });
});

describe('Arazzo message buffer', () => {
  it('drops the oldest unmatched message on a busy channel instead of failing', async () => {
    const buffered = createBufferedSubscription(() => undefined);
    for (let i = 0; i <= MAX_BUFFERED_MESSAGES + 10; i += 1) {
      buffered.push({ headers: {}, payload: i });
    }
    const match = await buffered.subscription.next(
      (message) => message.payload === MAX_BUFFERED_MESSAGES + 10,
      100,
      new AbortController().signal
    );
    expect(match.payload).toBe(MAX_BUFFERED_MESSAGES + 10);
    await expect(
      buffered.subscription.next(
        (message) => message.payload === 0,
        10,
        new AbortController().signal
      )
    ).rejects.toThrow('No matching message');
  });
});
