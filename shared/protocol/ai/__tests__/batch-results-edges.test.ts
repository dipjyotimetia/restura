import { describe, expect, it } from 'vitest';
import {
  anthropicBatchLine,
  anthropicMessageResult,
  openAiBatchLine,
  openAiCompletionResult,
} from '../batch-results';

describe('Anthropic batch result edges', () => {
  it('reads text, cache writes and a tool call with no input', () => {
    const result = anthropicMessageResult('claude-opus-5-5', {
      content: [
        'junk',
        { type: 'text', text: 'Hi ' },
        { type: 'text', text: 'there' },
        { type: 'tool_use', id: 't1', name: 'f' },
        { type: 'tool_use', id: 2, name: 'g' },
      ],
      stop_reason: 'end_turn',
      usage: { input_tokens: 3, cache_creation_input_tokens: 4, output_tokens: Number.NaN },
    });
    expect(result.text).toBe('Hi there');
    expect(result.toolCalls).toEqual([{ id: 't1', name: 'f', input: '{}' }]);
    expect(result.usage).toMatchObject({ promptTokens: 7, cacheWriteTokens: 4, batched: true });
    expect(result.usage?.cacheReadTokens).toBeUndefined();
    expect(result.stopReason).toBeDefined();
  });

  it('reads a message whose content is not a list and reports no usage', () => {
    expect(anthropicMessageResult('m', { content: 'x', usage: 'nope' })).toEqual({
      ok: true,
      text: '',
      toolCalls: [],
    });
  });

  it('maps errored lines with a nested or flat error, and expired lines', () => {
    const nested = anthropicBatchLine('m', {
      custom_id: 'a',
      result: { type: 'errored', error: { error: { message: 'overloaded' } } },
    });
    expect(nested?.result.error?.message).toBe('Batch request failed: overloaded');
    const flat = anthropicBatchLine('m', {
      custom_id: 'b',
      result: { type: 'errored', error: { message: 'bad request' } },
    });
    expect(flat?.result.error?.message).toBe('Batch request failed: bad request');
    expect(
      anthropicBatchLine('m', { custom_id: 'c', result: { type: 'expired' } })?.result.error
        ?.message
    ).toMatch(/expired/);
    expect(
      anthropicBatchLine('m', {
        custom_id: 'd',
        result: { type: 'succeeded', message: { content: [{ type: 'text', text: 'ok' }] } },
      })?.result.text
    ).toBe('ok');
  });
});

describe('OpenAI batch result edges', () => {
  it('reads a body with no choices or a choice with no message', () => {
    expect(openAiCompletionResult('gpt-6-luna', { choices: 'x' })).toEqual({
      ok: true,
      text: '',
      toolCalls: [],
    });
    expect(openAiCompletionResult('gpt-6-luna', { choices: [{ message: 'x' }] }).text).toBe('');
    expect(
      openAiCompletionResult('gpt-6-luna', {
        choices: [{ message: { content: 'hello', tool_calls: 'x' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: 'x' },
      })
    ).toMatchObject({ text: 'hello', usage: { promptTokens: 10, completionTokens: 2 } });
  });

  it('keeps a refusal when the finish reason is not a normal stop', () => {
    const result = openAiCompletionResult('gpt-6-luna', {
      choices: [{ message: { refusal: 'No.' }, finish_reason: 'content_filter' }],
    });
    expect(result.text).toBe('No.');
    expect(result.stopReason).not.toBe('refusal');
  });

  it('reads a successful line and the error message from the body', () => {
    const ok = openAiBatchLine('gpt-6-luna', {
      custom_id: 'a',
      response: { status_code: 200, body: { choices: [{ message: { content: 'yes' } }] } },
    });
    expect(ok?.result).toMatchObject({ ok: true, text: 'yes' });
    const bodyError = openAiBatchLine('m', {
      custom_id: 'b',
      response: { status_code: 400, body: { error: { message: 'bad model' } } },
      error: { message: 'ignored' },
    });
    expect(bodyError?.result.error?.message).toBe('Batch request failed: bad model');
    const lineError = openAiBatchLine('m', {
      custom_id: 'c',
      response: { status_code: 400, body: { error: { message: 7 } } },
      error: { message: 'line level' },
    });
    expect(lineError?.result.error?.message).toBe('Batch request failed: line level');
    expect(
      openAiBatchLine('m', { custom_id: 'd', response: { status_code: 'x', body: 'x' } })?.result
        .error?.message
    ).toBe('Batch request failed: status 0');
  });
});
