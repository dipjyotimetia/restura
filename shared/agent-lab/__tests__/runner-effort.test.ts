import { describe, expect, it } from 'vitest';
import type { GenerationRequest, ProviderAdapter } from '../provider';
import { ProviderRegistry } from '../provider';
import { AgentRunner } from '../runner';
import { AgentSuiteSchema } from '../schema';
import type { AgentSuite } from '../types';

function suite(effort?: 'low' | 'max'): AgentSuite {
  return {
    schemaVersion: 2,
    id: 'suite',
    name: 'Suite',
    mode: 'regression',
    agents: [
      {
        id: 'agent',
        model: { providerId: 'fake', model: 'model' },
        instructions: 'Answer.',
        tools: [],
        limits: { maxSteps: 2, maxWallTimeMs: 10_000 },
        ...(effort ? { effort } : {}),
      },
    ],
    tasks: [{ id: 'task', input: [{ type: 'text', text: 'Hi' }] }],
    graders: [],
    trials: 1,
  };
}

function recordingAdapter(reasoning: boolean, requests: GenerationRequest[]): ProviderAdapter {
  return {
    id: 'fake',
    async discoverModels() {
      return [];
    },
    async getCapabilities() {
      return {
        inputModalities: ['text'],
        outputModalities: ['text'],
        structuredOutput: false,
        toolCalling: true,
        parallelToolCalls: false,
        reasoning,
        continuation: false,
        serverTools: [],
      };
    },
    async generate(request) {
      requests.push(request);
      return {
        id: 'r',
        output: [{ type: 'text', text: 'done' }],
        toolCalls: [],
        stopReason: 'completed',
      };
    },
  };
}

const run = (s: AgentSuite, adapter: ProviderAdapter) =>
  new AgentRunner({
    providers: new ProviderRegistry([adapter]),
    async resolveTools() {
      return [];
    },
    async resolveCredential() {
      return undefined;
    },
  }).run({ suite: s, taskId: 'task', agentId: 'agent', trial: 1 });

describe('agent effort', () => {
  it("sends the agent's effort on every model call", async () => {
    const requests: GenerationRequest[] = [];
    const result = await run(suite('max'), recordingAdapter(true, requests));
    expect(result.status).toBe('passed');
    expect(requests[0]?.reasoning).toEqual({ effort: 'max' });
  });

  it('sends no reasoning controls when the agent sets no effort', async () => {
    const requests: GenerationRequest[] = [];
    await run(suite(), recordingAdapter(false, requests));
    expect(requests[0]).not.toHaveProperty('reasoning');
  });

  it('fails the run on a model without reasoning controls rather than drop the effort', async () => {
    const requests: GenerationRequest[] = [];
    const result = await run(suite('low'), recordingAdapter(false, requests));
    expect(result.status).not.toBe('passed');
    expect(requests).toHaveLength(0);
  });

  it('accepts effort in portable suite files and rejects unknown levels', () => {
    expect(AgentSuiteSchema.safeParse(suite('max')).success).toBe(true);
    const bad = suite();
    (bad.agents[0] as Record<string, unknown>).effort = 'extreme';
    expect(AgentSuiteSchema.safeParse(bad).success).toBe(false);
  });
});
