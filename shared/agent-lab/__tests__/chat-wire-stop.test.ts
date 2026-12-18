import { describe, expect, it } from 'vitest';
import { completionToGenerationResponse, generationMessagesToWire } from '../providers/chat-wire';

describe('chat-wire stop reasons and thinking replay', () => {
  const reasoning = [{ type: 'thinking' as const, thinking: 'plan', signature: 'sig' }];

  it('the agent bridge keeps reasoning as provider state and replays it', () => {
    const response = completionToGenerationResponse(
      {
        ok: true,
        text: '',
        toolCalls: [{ id: 't1', name: 'f', input: '{}' }],
        stopReason: 'tool_use',
        reasoning,
      },
      undefined
    );
    expect(response.stopReason).toBe('tool-calls');
    const wire = generationMessagesToWire([
      {
        role: 'assistant',
        content: response.output,
        toolCalls: response.toolCalls,
        providerState: response.providerState,
      },
    ]);
    expect(wire[0]?.reasoning).toEqual(reasoning);
  });

  it('maps cut and refused completions onto the agent stop reason', () => {
    const base = { ok: true, text: 'x', toolCalls: [] };
    expect(
      completionToGenerationResponse({ ...base, stopReason: 'max_tokens' }, undefined).stopReason
    ).toBe('max-tokens');
    expect(
      completionToGenerationResponse({ ...base, stopReason: 'content_filter' }, undefined)
        .stopReason
    ).toBe('refusal');
  });
});
