import { runJudge, runPairwiseJudge } from '@shared/protocol/ai/judge';
import {
  judgeCallArgs,
  judgeVerdictFormat,
  strictSchema,
  wireSafeSchema,
} from '@shared/protocol/ai/judge-format';
import type { CompletionResult } from '@shared/protocol/ai/types';
import { describe, expect, it, vi } from 'vitest';

const text = (t: string): CompletionResult => ({
  ok: true,
  text: t,
  toolCalls: [],
});

describe('judgeVerdictFormat', () => {
  it('uses a schema only where the provider enforces it', () => {
    for (const p of ['anthropic', 'openai', 'azure-openai', 'gemini'] as const) {
      expect(judgeVerdictFormat(p)).toBe('schema');
    }
    for (const p of [
      'openrouter',
      'ollama',
      'openai-compatible',
      'bedrock',
      'huggingface',
    ] as const) {
      expect(judgeVerdictFormat(p)).toBe('tool');
    }
    expect(judgeVerdictFormat(undefined)).toBe('tool');
  });
});

describe('strictSchema', () => {
  it('closes and requires every object, nested ones too, and keeps enums', () => {
    const out = strictSchema({
      type: 'object',
      properties: {
        list: {
          type: 'array',
          items: { type: 'object', properties: { a: { type: 'string', enum: ['x'] } } },
        },
        note: { type: 'string' },
      },
      required: ['list'],
    });
    expect(out).toEqual({
      type: 'object',
      properties: {
        list: {
          type: 'array',
          items: {
            type: 'object',
            properties: { a: { type: 'string', enum: ['x'] } },
            required: ['a'],
            additionalProperties: false,
          },
        },
        note: { type: 'string' },
      },
      required: ['list', 'note'],
      additionalProperties: false,
    });
  });
});

describe('strictSchema property names', () => {
  it('treats properties named like keywords as schemas', () => {
    expect(
      strictSchema({
        type: 'object',
        properties: { required: { type: 'object', properties: { x: { type: 'string' } } } },
      })
    ).toEqual({
      type: 'object',
      properties: {
        required: {
          type: 'object',
          properties: { x: { type: 'string' } },
          required: ['x'],
          additionalProperties: false,
        },
      },
      required: ['required'],
      additionalProperties: false,
    });
  });
});

describe('judgeCallArgs', () => {
  const tool = {
    name: 'submit_x',
    description: 'd',
    inputSchema: { type: 'object', properties: {} },
  };
  const messages = [
    { role: 'system' as const, content: 'Read it, then call the submit_x tool now.' },
    { role: 'user' as const, content: 'call the submit_x tool' },
  ];

  it('keeps the tool by default', () => {
    expect(judgeCallArgs(undefined, messages, tool)).toEqual([messages, [tool]]);
  });

  it('swaps the tool for a strict schema and rewords only the system prompt', () => {
    const [msgs, tools, schema] = judgeCallArgs('schema', messages, tool);
    expect(tools).toEqual([]);
    expect(schema?.name).toBe('submit_x');
    expect(msgs[0]?.content).toContain('reply with only a JSON object');
    expect(msgs[0]?.content).not.toContain('submit_x');
    expect(msgs[1]?.content).toBe('call the submit_x tool');
  });
});

describe('judges in schema mode', () => {
  it('runJudge reads a JSON verdict from the reply text', async () => {
    const complete = vi.fn(async () =>
      text(
        '{"criteria":[{"name":"overall","score":0.9,"pass":true,"reasoning":"ok"}],"overall_reasoning":"good"}'
      )
    );
    const verdict = await runJudge(
      { output: 'answer', rubric: 'be right', verdictFormat: 'schema' },
      complete
    );
    expect(verdict).toMatchObject({ score: 0.9, pass: true, reasoning: 'good' });
    const [, tools, schema] = complete.mock.calls[0] as unknown as [
      unknown,
      unknown[],
      { schema: object },
    ];
    expect(tools).toEqual([]);
    expect(schema.schema).toMatchObject({ additionalProperties: false });
  });

  it('runPairwiseJudge sends the schema on both orderings', async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(text('{"winner":"A","reasoning":"r"}'))
      .mockResolvedValueOnce(text('{"winner":"B","reasoning":"r"}'));
    const verdict = await runPairwiseJudge(
      { outputA: 'a', outputB: 'b', swapPositions: true, verdictFormat: 'schema' },
      complete
    );
    expect(verdict.winner).toBe('A');
    for (const call of complete.mock.calls) {
      expect(call[1]).toEqual([]);
      expect(call[2]).toMatchObject({ name: 'submit_comparison' });
      expect(call[0][0].content).not.toContain('submit_comparison');
    }
  });
});

describe('schema rejected by the provider', () => {
  const rejected = {
    ok: false,
    text: '',
    toolCalls: [],
    error: { code: 'provider' as const, message: 'Provider 400: response_format not supported' },
  };
  const toolCall = (input: object) => ({
    ok: true,
    text: '',
    toolCalls: [{ id: '1', name: 'submit_comparison', input: JSON.stringify(input) }],
  });

  it('retries in the tool format and keeps it for the rest of the verdict', async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce(toolCall({ winner: 'A', reasoning: 'r' }))
      .mockResolvedValueOnce(toolCall({ winner: 'B', reasoning: 'r' }));
    const verdict = await runPairwiseJudge(
      { outputA: 'a', outputB: 'b', swapPositions: true, verdictFormat: 'schema' },
      complete
    );
    expect(verdict.winner).toBe('A');
    expect(complete).toHaveBeenCalledTimes(3);
    expect(complete.mock.calls[0]?.[2]).toBeDefined();
    expect(complete.mock.calls[1]?.[2]).toBeUndefined();
    expect(complete.mock.calls[1]?.[1]).toHaveLength(1);
    expect(complete.mock.calls[2]?.[2]).toBeUndefined();
  });

  it('does not retry other failures or the tool format', async () => {
    const network = {
      ...rejected,
      error: { code: 'network' as const, message: 'Provider 400: odd' },
    };
    const auth = { ...rejected, error: { code: 'provider' as const, message: 'Provider 401: no' } };
    for (const [format, failure] of [
      ['schema', network],
      ['schema', auth],
      ['tool', rejected],
    ] as const) {
      const complete = vi.fn().mockResolvedValue(failure);
      await expect(
        runJudge({ output: 'o', rubric: 'r', verdictFormat: format }, complete)
      ).rejects.toThrow();
      expect(complete).toHaveBeenCalledTimes(1);
    }
  });
});

describe('wireSafeSchema', () => {
  it('makes every property required and drops bounds providers reject', () => {
    expect(
      wireSafeSchema({
        type: 'object',
        required: ['label'],
        properties: {
          label: { type: 'string', enum: ['a', 'b'], maxLength: 5 },
          score: { type: 'number', minimum: 0, maximum: 1 },
          tags: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 2 },
          one: { type: 'array', items: { type: 'string' }, minItems: 1 },
          minimum: { type: 'integer', exclusiveMaximum: 9, multipleOf: 2 },
        },
      })
    ).toEqual({
      type: 'object',
      required: ['label', 'score', 'tags', 'one', 'minimum'],
      additionalProperties: false,
      properties: {
        label: { type: 'string', enum: ['a', 'b'] },
        score: { type: 'number' },
        tags: { type: 'array', items: { type: 'string' } },
        one: { type: 'array', items: { type: 'string' }, minItems: 1 },
        minimum: { type: 'integer' },
      },
    });
  });

  it('keeps $defs names and nested objects strict', () => {
    const out = wireSafeSchema({
      $defs: { maxLength: { type: 'object', properties: { x: { type: 'string' } } } },
      anyOf: [{ $ref: '#/$defs/maxLength' }, { const: 3 }],
    }) as Record<string, unknown>;
    expect(out).toEqual({
      $defs: {
        maxLength: {
          type: 'object',
          properties: { x: { type: 'string' } },
          required: ['x'],
          additionalProperties: false,
        },
      },
      anyOf: [{ $ref: '#/$defs/maxLength' }, { const: 3 }],
    });
  });
});
