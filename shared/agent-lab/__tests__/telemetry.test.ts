import { describe, expect, it } from 'vitest';
import { projectTraceForTelemetry } from '../telemetry';

describe('OpenTelemetry export', () => {
  it('projects only allowlisted metadata from a trace', () => {
    const projected = projectTraceForTelemetry({
      id: 'trace',
      suiteId: 'suite',
      taskId: 'task',
      trial: 1,
      agentId: 'agent',
      startedAt: 10,
      finishedAt: 20,
      events: [
        {
          id: 'model',
          traceId: 'trace',
          sequence: 0,
          timestamp: 12,
          type: 'model.completed',
          providerId: 'openai.responses',
          model: 'gpt',
          output: [{ type: 'text', text: 'never export this' }],
          durationMs: 5,
          usage: { inputTokens: 2, outputTokens: 1 },
        },
        {
          id: 'tool',
          traceId: 'trace',
          sequence: 1,
          timestamp: 16,
          type: 'tool.failed',
          toolCallId: 'call',
          toolName: 'request',
          error: 'Authorization: secret',
          durationMs: 2,
        },
      ],
    });

    expect(projected).toEqual({
      id: 'trace',
      suiteId: 'suite',
      taskId: 'task',
      trial: 1,
      agentId: 'agent',
      startedAt: 10,
      finishedAt: 20,
      events: [
        {
          id: 'model',
          type: 'model.completed',
          timestamp: 12,
          providerId: 'openai.responses',
          model: 'gpt',
          durationMs: 5,
          usage: { inputTokens: 2, outputTokens: 1 },
        },
        {
          id: 'tool',
          type: 'tool.failed',
          timestamp: 16,
          toolName: 'request',
          durationMs: 2,
        },
      ],
    });
  });

  it('handles optional metadata and every exportable event category', () => {
    const projected = projectTraceForTelemetry({
      id: 'trace-optional',
      suiteId: 'suite',
      taskId: 'task',
      trial: 1,
      agentId: 'agent',
      startedAt: 10,
      events: [
        {
          id: 'model-without-usage',
          traceId: 'trace-optional',
          sequence: 0,
          timestamp: 12,
          type: 'model.completed',
          providerId: 'openai.responses',
          model: 'gpt',
          output: [],
          durationMs: 2,
          costUSD: 0.01,
        },
        {
          id: 'failed-model',
          traceId: 'trace-optional',
          sequence: 1,
          timestamp: 14,
          type: 'model.failed',
          providerId: 'openai.responses',
          model: 'gpt',
          error: 'kept local',
          durationMs: 2,
        },
        {
          id: 'completed-tool',
          traceId: 'trace-optional',
          sequence: 2,
          timestamp: 16,
          type: 'tool.completed',
          toolCallId: 'call',
          toolName: 'request',
          output: [],
          durationMs: 2,
        },
        {
          id: 'completed-run',
          traceId: 'trace-optional',
          sequence: 3,
          timestamp: 18,
          type: 'run.completed',
          status: 'passed',
        },
        {
          id: 'unexported-event',
          traceId: 'trace-optional',
          sequence: 4,
          timestamp: 20,
          type: 'agent.started',
        } as never,
      ],
    });

    expect(projected).toEqual({
      id: 'trace-optional',
      suiteId: 'suite',
      taskId: 'task',
      trial: 1,
      agentId: 'agent',
      startedAt: 10,
      events: [
        {
          id: 'model-without-usage',
          type: 'model.completed',
          timestamp: 12,
          providerId: 'openai.responses',
          model: 'gpt',
          durationMs: 2,
          costUSD: 0.01,
        },
        {
          id: 'failed-model',
          type: 'model.failed',
          timestamp: 14,
          providerId: 'openai.responses',
          model: 'gpt',
          durationMs: 2,
        },
        {
          id: 'completed-tool',
          type: 'tool.completed',
          timestamp: 16,
          toolName: 'request',
          durationMs: 2,
        },
        { id: 'completed-run', type: 'run.completed', timestamp: 18, status: 'passed' },
      ],
    });
  });
});
