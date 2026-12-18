import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerationRequest, GenerationResponse, ProviderAdapter } from '../provider';
import { ProviderRegistry } from '../provider';
import { AgentRunner, type AgentTool } from '../runner';
import { truncateToolOutputForModel } from '../tool-output';
import type { AgentSuite } from '../types';

const capabilities = {
  inputModalities: ['text'] as const,
  outputModalities: ['text'] as const,
  structuredOutput: false,
  toolCalling: true,
  parallelToolCalls: true,
  reasoning: false,
  continuation: false,
  serverTools: [],
};

function suite(maxSteps = 4): AgentSuite {
  return {
    schemaVersion: 2,
    id: 'suite',
    name: 'Suite',
    mode: 'regression',
    agents: [
      {
        id: 'agent',
        model: { providerId: 'fake', model: 'model' },
        instructions: 'Use tools.',
        tools: [{ kind: 'restura-request', requestId: 'request-1' }],
        limits: { maxSteps, maxWallTimeMs: 10_000 },
      },
    ],
    tasks: [{ id: 'task', input: [{ type: 'text', text: 'Lookup order 42' }] }],
    graders: [],
    trials: 1,
  };
}

function fakeAdapter(responses: GenerationResponse[]): ProviderAdapter {
  let index = 0;
  return {
    id: 'fake',
    async discoverModels() {
      return [];
    },
    async getCapabilities() {
      return capabilities;
    },
    async generate() {
      return responses[index++]!;
    },
  };
}

const lookupTool: AgentTool = {
  definition: {
    name: 'orders.get',
    description: 'Get an order',
    inputSchema: { type: 'object' },
  },
  permissionClass: 'read',
  async execute(args) {
    return [{ type: 'json', value: { args, status: 'paid' } }];
  },
};

describe('AgentRunner', () => {
  afterEach(() => vi.useRealTimers());
  it('executes a tool loop and records a strictly ordered trace', async () => {
    const registry = new ProviderRegistry([
      fakeAdapter([
        {
          id: 'r1',
          output: [],
          toolCalls: [{ id: 'call-1', name: 'orders.get', arguments: { id: 42 } }],
          stopReason: 'tool-calls',
        },
        {
          id: 'r2',
          output: [{ type: 'text', text: 'Order 42 is paid.' }],
          toolCalls: [],
          stopReason: 'completed',
        },
      ]),
    ]);
    const runner = new AgentRunner({
      providers: registry,
      async resolveTools() {
        return [lookupTool];
      },
      async resolveCredential() {
        return undefined;
      },
    });

    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });

    expect(result.status).toBe('passed');
    expect(result.output).toEqual([{ type: 'text', text: 'Order 42 is paid.' }]);
    expect(result.trace.events.map((event) => event.type)).toEqual([
      'run.started',
      'model.requested',
      'model.completed',
      'tool.requested',
      'policy.decision',
      'tool.completed',
      'model.requested',
      'model.completed',
      'run.completed',
    ]);
    expect(result.trace.events.map((event) => event.sequence)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('disposes platform tool resources after the run settles', async () => {
    const dispose = vi.fn(async () => undefined);
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [{ type: 'text', text: 'done' }],
            toolCalls: [],
            stopReason: 'completed',
          },
        ]),
      ]),
      async resolveTools() {
        return { tools: [lookupTool], dispose };
      },
      async resolveCredential() {
        return undefined;
      },
    });

    await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });

    expect(dispose).toHaveBeenCalledOnce();
  });

  it('injects selected grounding as evidence and records its provenance', async () => {
    const generate = vi.fn(async (_request: GenerationRequest) => ({
      id: 'r1',
      output: [{ type: 'text' as const, text: 'done' }],
      toolCalls: [],
      stopReason: 'completed' as const,
    }));
    const adapter = fakeAdapter([]);
    adapter.generate = generate;
    const configured = suite();
    configured.grounding = { sourceIds: ['orders-schema'], maxBytes: 1024 };
    const runner = new AgentRunner({
      providers: new ProviderRegistry([adapter]),
      async resolveTools() {
        return [];
      },
      async resolveCredential() {
        return undefined;
      },
      async resolveGrounding() {
        return [
          {
            sourceId: 'orders-schema',
            kind: 'openapi',
            label: 'Orders API',
            version: 'v1',
            content: 'GET /orders/{id}',
            truncated: false,
          },
        ];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(generate.mock.calls[0]?.[0].messages[0]?.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('GET /orders/{id}'),
    });
    expect(result.trace.events).toContainEqual(
      expect.objectContaining({ type: 'context.retrieved', sourceId: 'orders-schema' })
    );
  });

  it('denies sensitive tools before execution when approval is refused', async () => {
    let executed = false;
    const mutationTool: AgentTool = {
      ...lookupTool,
      permissionClass: 'mutation',
      async execute() {
        executed = true;
        return [];
      },
    };
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call-1', name: 'orders.get', arguments: {} }],
          },
          { id: 'r2', output: [{ type: 'text', text: 'Could not update it.' }], toolCalls: [] },
        ]),
      ]),
      async resolveTools() {
        return [mutationTool];
      },
      async resolveCredential() {
        return undefined;
      },
      async requestApproval() {
        return 'denied';
      },
    });

    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });

    expect(executed).toBe(false);
    // The denial goes back to the model as an error result; the agent then finishes.
    expect(result.status).toBe('passed');
    expect(result.output).toEqual([{ type: 'text', text: 'Could not update it.' }]);
    expect(result.trace.events.map((event) => event.type)).toContain('approval.resolved');
    expect(result.trace.events).toContainEqual(
      expect.objectContaining({
        type: 'policy.decision',
        decision: 'denied',
        subject: 'orders.get',
      })
    );
  });

  it('records and applies the named policy profile before prompting', async () => {
    let executed = false;
    const configured = suite();
    configured.agents[0]!.policyId = 'local-write';
    configured.policies = [
      {
        id: 'local-write',
        name: 'Local write workflow',
        version: 1,
        autoApprove: ['mutation'],
        ciEligible: false,
      },
    ];
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call-1', name: 'orders.get', arguments: {} }],
            stopReason: 'tool-calls',
          },
          {
            id: 'r2',
            output: [{ type: 'text', text: 'done' }],
            toolCalls: [],
            stopReason: 'completed',
          },
        ]),
      ]),
      async resolveTools() {
        return [
          {
            ...lookupTool,
            permissionClass: 'mutation',
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
      async resolveCredential() {
        return undefined;
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.status).toBe('passed');
    expect(executed).toBe(true);
    expect(result.trace.events).toContainEqual(
      expect.objectContaining({
        type: 'policy.decision',
        subject: 'orders.get',
        decision: 'allowed',
        reason: 'policy local-write auto-approved mutation tool',
      })
    );
    expect(result.trace.events.map((event) => event.type)).not.toContain('approval.requested');
  });

  it('does not execute a tool after cancellation wins over a pending approval', async () => {
    let resolveApproval!: (decision: 'approved' | 'denied') => void;
    let approvalRequested!: () => void;
    const approvalStarted = new Promise<void>((resolve) => (approvalRequested = resolve));
    let executed = false;
    const controller = new AbortController();
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call-1', name: 'orders.get', arguments: {} }],
            stopReason: 'tool-calls',
          },
        ]),
      ]),
      async resolveTools() {
        return [
          {
            ...lookupTool,
            permissionClass: 'mutation',
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
      async resolveCredential() {
        return undefined;
      },
      requestApproval() {
        approvalRequested();
        return new Promise<'approved' | 'denied'>((resolve) => (resolveApproval = resolve));
      },
    });

    const result = runner.run({
      suite: suite(),
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
      signal: controller.signal,
    });
    await approvalStarted;
    controller.abort();
    resolveApproval('approved');

    expect((await result).status).toBe('cancelled');
    expect(executed).toBe(false);
  });

  it('stops a non-terminating model at the configured step limit', async () => {
    const repeated = Array.from({ length: 3 }, (_, index) => ({
      id: `r${index}`,
      output: [],
      toolCalls: [{ id: `call-${index}`, name: 'orders.get', arguments: {} }],
    }));
    const runner = new AgentRunner({
      providers: new ProviderRegistry([fakeAdapter(repeated)]),
      async resolveTools() {
        return [lookupTool];
      },
      async resolveCredential() {
        return undefined;
      },
    });

    const result = await runner.run({
      suite: suite(2),
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.status).toBe('error');
    expect(result.error).toBe('agent exceeded maxSteps (2)');
  });

  it('actively aborts a hung provider at the wall-time limit', async () => {
    vi.useFakeTimers();
    const adapter = fakeAdapter([]);
    adapter.generate = async (_request, context) =>
      new Promise((_resolve, reject) => {
        context.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
    const runner = new AgentRunner({
      providers: new ProviderRegistry([adapter]),
      async resolveTools() {
        return [];
      },
      async resolveCredential() {
        return undefined;
      },
    });
    const configured = suite();
    configured.agents[0]!.limits.maxWallTimeMs = 100;
    const pending = runner.run({ suite: configured, taskId: 'task', agentId: 'agent', trial: 1 });
    await vi.advanceTimersByTimeAsync(101);
    const result = await pending;
    expect(result.status).toBe('error');
    expect(result.error).toBe('agent exceeded maxWallTimeMs (100)');
  });

  it('applies the output byte budget to untrusted tool output', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxOutputBytes = 1024;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call', name: 'large', arguments: {} }],
          },
        ]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [
          {
            definition: { name: 'large', description: 'large', inputSchema: {} },
            permissionClass: 'read',
            async execute() {
              return [{ type: 'text' as const, text: 'x'.repeat(2_000) }];
            },
          },
        ];
      },
    });
    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });
    expect(result.status).toBe('error');
    expect(result.error).toContain('exceeded maxOutputBytes (1024)');
  });

  it('applies the output byte budget to opaque provider continuation state', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxOutputBytes = 1024;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            providerState: [{ type: 'reasoning', encrypted_content: 'x'.repeat(2_000) }],
            toolCalls: [{ id: 'call', name: 'orders.get', arguments: {} }],
          },
        ]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [lookupTool];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.status).toBe('error');
    expect(result.error).toContain('exceeded maxOutputBytes (1024)');
    expect(result.trace.events.map((event) => event.type)).not.toContain('model.completed');
  });

  it('passes only remaining tokens to later turns', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    const requests: GenerationRequest[] = [];
    const adapter = fakeAdapter([
      {
        id: 'r1',
        output: [],
        toolCalls: [{ id: 'call', name: 'orders.get', arguments: {} }],
        usage: { inputTokens: 50, outputTokens: 0 },
      },
      {
        id: 'r2',
        output: [{ type: 'text', text: 'done' }],
        toolCalls: [],
        usage: { inputTokens: 10, outputTokens: 10 },
      },
    ]);
    const generate = adapter.generate.bind(adapter);
    adapter.generate = async (request, context) => {
      requests.push(request);
      return generate(request, context);
    };
    const runner = new AgentRunner({
      providers: new ProviderRegistry([adapter]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [lookupTool];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.status).toBe('passed');
    expect(requests.map((request) => request.maxOutputTokens)).toEqual([100, 50]);
  });

  it('fails before tools after token overshoot', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    let executed = false;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call', name: 'orders.get', arguments: {} }],
            usage: { inputTokens: 90, outputTokens: 20 },
          },
        ]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [
          {
            ...lookupTool,
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.error).toContain('exceeded maxTokens (100)');
    expect(executed).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'tool.requested')).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'model.completed')).toBe(false);
    expect(result.trace.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'model.failed', error: 'agent exceeded maxTokens (100)' }),
      ])
    );
  });

  it('fails closed when usage is absent under a token budget', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([{ id: 'r1', output: [{ type: 'text', text: 'done' }], toolCalls: [] }]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.error).toContain('provider usage is unknown');
    expect(result.trace.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'model.failed',
          error: expect.stringContaining('provider usage is unknown'),
        }),
      ])
    );
  });

  it('accepts a terminal response that exactly consumes the token budget', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [{ type: 'text', text: 'done' }],
            toolCalls: [],
            usage: { inputTokens: 80, outputTokens: 20 },
          },
        ]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.status).toBe('passed');
    expect(result.output).toEqual([{ type: 'text', text: 'done' }]);
    expect(result.trace.events.some((event) => event.type === 'model.completed')).toBe(true);
  });

  it('rejects an exactly exhausted tool response before tools or another provider call', async () => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    let providerCalls = 0;
    let executed = false;
    const adapter = fakeAdapter([
      {
        id: 'r1',
        output: [],
        toolCalls: [{ id: 'call', name: 'orders.get', arguments: {} }],
        usage: { inputTokens: 80, outputTokens: 20 },
      },
    ]);
    const generate = adapter.generate.bind(adapter);
    adapter.generate = async (request, context) => {
      providerCalls += 1;
      return generate(request, context);
    };
    const runner = new AgentRunner({
      providers: new ProviderRegistry([adapter]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [
          {
            ...lookupTool,
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.error).toBe('agent exceeded maxTokens (100)');
    expect(providerCalls).toBe(1);
    expect(executed).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'model.completed')).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'tool.requested')).toBe(false);
  });

  it.each([
    ['partial', { inputTokens: 10 }],
    ['negative', { inputTokens: -1, outputTokens: 1 }],
    ['fractional', { inputTokens: 1.5, outputTokens: 1 }],
    ['NaN', { inputTokens: Number.NaN, outputTokens: 1 }],
    ['Infinity', { inputTokens: Number.POSITIVE_INFINITY, outputTokens: 1 }],
  ])('rejects %s provider usage before model completion or tools', async (_label, usage) => {
    const configured = suite();
    configured.agents[0]!.limits.maxTokens = 100;
    let approved = false;
    let executed = false;
    const invalidResponse = {
      id: 'r1',
      output: [],
      toolCalls: [{ id: 'call', name: 'orders.get', arguments: {} }],
      usage,
    } as unknown as GenerationResponse;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([fakeAdapter([invalidResponse])]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [
          {
            ...lookupTool,
            permissionClass: 'mutation',
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
      async requestApproval() {
        approved = true;
        return 'approved';
      },
    });

    const result = await runner.run({
      suite: configured,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });

    expect(result.error).toBe('agent cannot enforce maxTokens because provider usage is invalid');
    expect(approved).toBe(false);
    expect(executed).toBe(false);
    expect(result.trace.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'model.failed',
          error: 'agent cannot enforce maxTokens because provider usage is invalid',
        }),
      ])
    );
    expect(result.trace.events.some((event) => event.type === 'model.completed')).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'tool.requested')).toBe(false);
    expect(result.trace.events.some((event) => event.type === 'approval.requested')).toBe(false);
  });

  it('validates provider tool arguments before approval or execution', async () => {
    let executed = false;
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [],
            toolCalls: [{ id: 'call', name: 'typed', arguments: { id: 'wrong' } }],
          },
        ]),
      ]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [
          {
            definition: {
              name: 'typed',
              description: 'typed',
              inputSchema: {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'number' } },
              },
            },
            permissionClass: 'mutation',
            async execute() {
              executed = true;
              return [];
            },
          },
        ];
      },
      async requestApproval() {
        throw new Error('must not request approval');
      },
    });
    const failFast = suite();
    failFast.agents[0]!.limits.toolErrors = 'fail-run';
    const result = await runner.run({
      suite: failFast,
      taskId: 'task',
      agentId: 'agent',
      trial: 1,
    });
    expect(executed).toBe(false);
    expect(result.error).toContain('invalid arguments for tool typed');
    expect(result.trace.events.map((event) => event.type)).toContain('tool.failed');
  });
});

describe('AgentRunner per-call maxOutputTokens clamp (#1021)', () => {
  async function firstCallMaxOutput(maxTokens: number | undefined, modelCap?: number) {
    const configured = suite();
    if (maxTokens !== undefined) configured.agents[0]!.limits.maxTokens = maxTokens;
    const requests: GenerationRequest[] = [];
    const adapter = fakeAdapter([
      { id: 'r', output: [{ type: 'text', text: 'done' }], toolCalls: [] },
    ]);
    const generate = adapter.generate.bind(adapter);
    adapter.generate = async (request, context) => {
      requests.push(request);
      return generate(request, context);
    };
    if (modelCap !== undefined) {
      adapter.getCapabilities = async () => ({ ...capabilities, maxOutputTokens: modelCap });
    }
    const runner = new AgentRunner({
      providers: new ProviderRegistry([adapter]),
      async resolveCredential() {
        return undefined;
      },
      async resolveTools() {
        return [lookupTool];
      },
    });
    await runner.run({ suite: configured, taskId: 'task', agentId: 'agent', trial: 1 });
    return requests[0]?.maxOutputTokens;
  }

  it('asks for at most 32768 when the model cap is unknown', async () => {
    expect(await firstCallMaxOutput(500_000)).toBe(32_768);
  });

  it('caps a known large model cap at the IPC limit of 128000', async () => {
    expect(await firstCallMaxOutput(500_000, 200_000)).toBe(128_000);
  });

  it('caps at the known model output limit', async () => {
    expect(await firstCallMaxOutput(100_000, 4_096)).toBe(4_096);
  });

  it('uses the remaining budget when it is the smallest', async () => {
    expect(await firstCallMaxOutput(1_000, 4_096)).toBe(1_000);
  });

  it('leaves the provider default when there is no run budget', async () => {
    expect(await firstCallMaxOutput(undefined, 4_096)).toBeUndefined();
  });
});

describe('truncateToolOutputForModel', () => {
  it('keeps image and document blocks when truncating text', () => {
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'AAAA' };
    const doc = { type: 'document' as const, mimeType: 'application/pdf', uri: 'file:///a.pdf' };
    const out = truncateToolOutputForModel(
      [{ type: 'text', text: 'x'.repeat(50) }, image, doc],
      10
    );
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ type: 'text' });
    expect(out.slice(1)).toEqual([image, doc]);
  });

  it('does not split a surrogate pair at the cut', () => {
    // The 10th UTF-16 unit is the high half of the emoji.
    const out = truncateToolOutputForModel(
      [{ type: 'text', text: `${'a'.repeat(9)}\u{1F600}tail` }],
      10
    );
    const text = (out[0] as { text: string }).text;
    expect(text.startsWith(`${'a'.repeat(9)}\n[truncated`)).toBe(true);
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('passes small outputs through untouched', () => {
    const blocks = [{ type: 'text' as const, text: 'ok' }];
    expect(truncateToolOutputForModel(blocks, 10)).toBe(blocks);
  });
});

describe('AgentRunner tool errors and stop reasons', () => {
  function recordingAdapter(responses: GenerationResponse[], requests: GenerationRequest[]) {
    let index = 0;
    return {
      id: 'fake',
      async discoverModels() {
        return [];
      },
      async getCapabilities() {
        return capabilities;
      },
      async generate(request: GenerationRequest) {
        requests.push(structuredClone(request));
        return responses[index++]!;
      },
    } satisfies ProviderAdapter;
  }

  const failingTool: AgentTool = {
    ...lookupTool,
    async execute() {
      throw new Error('upstream 503');
    },
  };

  it('returns a thrown tool error to the model so the agent can recover', async () => {
    const requests: GenerationRequest[] = [];
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        recordingAdapter(
          [
            {
              id: 'r1',
              output: [],
              toolCalls: [{ id: 'c1', name: 'orders.get', arguments: {} }],
            },
            { id: 'r2', output: [{ type: 'text', text: 'Service is down.' }], toolCalls: [] },
          ],
          requests
        ),
      ]),
      async resolveTools() {
        return [failingTool];
      },
      async resolveCredential() {
        return undefined;
      },
    });
    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });
    expect(result.status).toBe('passed');
    const toolMessage = requests[1]?.messages.at(-1);
    expect(toolMessage).toMatchObject({ role: 'tool', toolCallId: 'c1', isError: true });
    expect(JSON.stringify(toolMessage?.content)).toContain('upstream 503');
    expect(result.trace.events.map((event) => event.type)).toContain('tool.failed');
  });

  it('returns an unknown tool name to the model', async () => {
    const requests: GenerationRequest[] = [];
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        recordingAdapter(
          [
            { id: 'r1', output: [], toolCalls: [{ id: 'c1', name: 'nope', arguments: {} }] },
            { id: 'r2', output: [{ type: 'text', text: 'done' }], toolCalls: [] },
          ],
          requests
        ),
      ]),
      async resolveTools() {
        return [lookupTool];
      },
      async resolveCredential() {
        return undefined;
      },
    });
    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });
    expect(result.status).toBe('passed');
    expect(JSON.stringify(requests[1]?.messages.at(-1)?.content)).toContain('unavailable tool');
  });

  it('fails a reply cut at the output cap instead of scoring it', async () => {
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [{ type: 'text', text: 'Half an ans' }],
            toolCalls: [],
            stopReason: 'max-tokens',
          },
        ]),
      ]),
      async resolveTools() {
        return [];
      },
      async resolveCredential() {
        return undefined;
      },
    });
    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });
    expect(result.status).toBe('error');
    expect(result.error).toContain('cut off');
  });

  it('returns a refusal as the answer without running its tool calls', async () => {
    const execute = vi.fn(async () => [{ type: 'text' as const, text: 'ran' }]);
    const runner = new AgentRunner({
      providers: new ProviderRegistry([
        fakeAdapter([
          {
            id: 'r1',
            output: [{ type: 'text', text: 'I cannot help with that.' }],
            toolCalls: [{ id: 'c1', name: 'orders.get', arguments: {} }],
            stopReason: 'refusal',
          },
        ]),
      ]),
      async resolveTools() {
        return [{ ...lookupTool, execute }];
      },
      async resolveCredential() {
        return undefined;
      },
    });
    const result = await runner.run({ suite: suite(), taskId: 'task', agentId: 'agent', trial: 1 });
    expect(result.status).not.toBe('error');
    expect(execute).not.toHaveBeenCalled();
  });
});
