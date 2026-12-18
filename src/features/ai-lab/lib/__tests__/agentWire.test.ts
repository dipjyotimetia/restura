import type { GenerationRequest } from '@shared/agent-lab';
import { describe, expect, it } from 'vitest';
import { wireControls } from '../agentWire';

describe('wireControls', () => {
  it('sends a strict, bound-free version of the structured output schema', () => {
    const request = {
      structuredOutput: {
        type: 'object',
        required: ['label', 'score'],
        additionalProperties: false,
        properties: {
          label: { type: 'string', enum: ['pass', 'fail'] },
          score: { type: 'number', minimum: 0, maximum: 1 },
          reasoning: { type: 'string' },
        },
      },
      reasoning: { effort: 'high' },
    } as unknown as GenerationRequest;
    expect(wireControls(request)).toEqual({
      effort: 'high',
      responseSchema: {
        name: 'agent_output',
        schema: {
          type: 'object',
          required: ['label', 'score', 'reasoning'],
          additionalProperties: false,
          properties: {
            label: { type: 'string', enum: ['pass', 'fail'] },
            score: { type: 'number' },
            reasoning: { type: 'string' },
          },
        },
      },
    });
  });

  it('leaves out effort "none" and an absent schema', () => {
    expect(wireControls({ reasoning: { effort: 'none' } } as unknown as GenerationRequest)).toEqual(
      {}
    );
  });
});
