import type { Fetcher, FetcherRequest } from '@shared/protocol/types';
import { describe, expect, it } from 'vitest';
import {
  type BatchConnection,
  buildBatchBodies,
  cancelBatch,
  getBatchResults,
  getBatchStatus,
  submitBatch,
  supportsBatch,
} from '../batch';
import {
  anthropicBatchLine,
  anthropicMessageResult,
  openAiBatchLine,
  openAiCompletionResult,
  parseJsonLines,
} from '../batch-results';

type Call = FetcherRequest & { headers: Record<string, string> };

function fakeFetcher(answer: (req: Call) => { status?: number; body: unknown }): {
  fetcher: Fetcher;
  calls: Call[];
} {
  const calls: Call[] = [];
  const fetcher: Fetcher = async (req) => {
    const call = req as Call;
    calls.push(call);
    const { status = 200, body } = answer(call);
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      status,
      statusText: '',
      headers: new Headers(),
      contentLengthHeader: null,
      text: async () => text,
    };
  };
  return { fetcher, calls };
}

const conn = (fetcher: Fetcher): BatchConnection => ({
  fetcher,
  apiKey: 'sk-test-key',
  signal: new AbortController().signal,
});

const user = (content: string) => [{ role: 'user' as const, content }];

describe('supportsBatch', () => {
  it('is true only for Anthropic and OpenAI', () => {
    expect(supportsBatch('anthropic')).toBe(true);
    expect(supportsBatch('openai')).toBe(true);
    expect(supportsBatch('gemini')).toBe(false);
    expect(supportsBatch(undefined)).toBe(false);
  });
});

describe('buildBatchBodies', () => {
  const spec = {
    provider: 'anthropic' as const,
    model: 'claude-opus-5-5',
    apiKeyHandleId: '',
    rawMode: false,
  };

  it('builds the live route body without streaming', () => {
    const [anthropic] = buildBatchBodies(spec, [{ customId: 'case-0', messages: user('hi') }]);
    expect(anthropic?.body.stream).toBeUndefined();
    expect(anthropic?.body.model).toBe('claude-opus-5-5');
    const [openai] = buildBatchBodies(
      { ...spec, provider: 'openai', model: 'gpt-6-luna', effort: 'low' },
      [{ customId: 'case-0', messages: user('hi') }]
    );
    expect(openai?.body.stream).toBeUndefined();
    expect(openai?.body.stream_options).toBeUndefined();
    expect(openai?.body.reasoning_effort).toBe('low');
  });

  it('refuses raw secrets unless raw mode is on', () => {
    const secret = user('token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB');
    expect(() => buildBatchBodies(spec, [{ customId: 'a', messages: secret }])).toThrow(
      /raw secrets/
    );
    expect(() =>
      buildBatchBodies({ ...spec, rawMode: true }, [{ customId: 'a', messages: secret }])
    ).not.toThrow();
  });

  it('rejects empty, oversized, duplicate and malformed ids', () => {
    expect(() => buildBatchBodies(spec, [])).toThrow(/at least one/);
    const item = { customId: 'a', messages: user('x') };
    expect(() => buildBatchBodies(spec, [item, item])).toThrow(/unique/);
    expect(() => buildBatchBodies(spec, [{ ...item, customId: 'a/b' }])).toThrow(/unique/);
    expect(() =>
      buildBatchBodies(
        spec,
        Array.from({ length: 10_001 }, (_, i) => ({ ...item, customId: `c${i}` }))
      )
    ).toThrow(/at most/);
  });
});

describe('Anthropic batches', () => {
  it('submits, polls, reads results and cancels', async () => {
    const { fetcher, calls } = fakeFetcher((req) => {
      if (req.url.endsWith('/v1/messages/batches') && req.method === 'POST') {
        return { body: { id: 'msgbatch_1' } };
      }
      if (req.url.endsWith('/results')) {
        return {
          body: [
            JSON.stringify({
              custom_id: 'case-0',
              result: {
                type: 'succeeded',
                message: {
                  content: [{ type: 'text', text: 'Hello' }],
                  stop_reason: 'end_turn',
                  usage: { input_tokens: 1000, output_tokens: 1000 },
                },
              },
            }),
            JSON.stringify({
              custom_id: 'case-1',
              result: {
                type: 'errored',
                error: { type: 'error', error: { message: 'bad request' } },
              },
            }),
            JSON.stringify({ custom_id: 'case-2', result: { type: 'expired' } }),
            '{torn',
          ].join('\n'),
        };
      }
      if (req.url.endsWith('/cancel')) return { body: { id: 'msgbatch_1' } };
      return {
        body: {
          processing_status: 'in_progress',
          request_counts: { processing: 2, succeeded: 1, errored: 0, canceled: 0, expired: 0 },
        },
      };
    });
    const c = conn(fetcher);
    const id = await submitBatch(c, 'anthropic', [
      { customId: 'case-0', body: { model: 'claude-opus-5-5' } },
    ]);
    expect(id).toBe('msgbatch_1');
    expect(calls[0]?.headers['x-api-key']).toBe('sk-test-key');
    expect(JSON.parse(String(calls[0]?.body))).toEqual({
      requests: [{ custom_id: 'case-0', params: { model: 'claude-opus-5-5' } }],
    });
    expect(await getBatchStatus(c, 'anthropic', id)).toEqual({
      state: 'running',
      total: 3,
      done: 1,
      failed: 0,
    });
    const results = await getBatchResults(c, 'anthropic', 'claude-opus-5-5', id);
    expect(results['case-0']?.text).toBe('Hello');
    // Opus 5.5: $4 in + $20 out per MTok, halved for batch.
    expect(results['case-0']?.usage?.estimatedCostUSD).toBeCloseTo(0.012);
    expect(results['case-1']?.error?.message).toMatch(/bad request/);
    expect(results['case-2']?.error?.message).toMatch(/expired/);
    await cancelBatch(c, 'anthropic', id);
    expect(calls.at(-1)?.url).toBe(
      'https://api.anthropic.com/v1/messages/batches/msgbatch_1/cancel'
    );
  });

  it('reports an ended batch', async () => {
    const { fetcher } = fakeFetcher(() => ({
      body: { processing_status: 'ended', request_counts: { succeeded: 2, errored: 1 } },
    }));
    expect(await getBatchStatus(conn(fetcher), 'anthropic', 'b1')).toEqual({
      state: 'ended',
      total: 3,
      done: 3,
      failed: 1,
    });
  });

  it('refuses a batch id that is not a plain token', async () => {
    const { fetcher, calls } = fakeFetcher(() => ({ body: {} }));
    await expect(getBatchStatus(conn(fetcher), 'anthropic', '../files')).rejects.toThrow(
      /batch id/
    );
    await expect(
      submitBatch(conn(fetcher), 'anthropic', [{ customId: 'a', body: {} }])
    ).rejects.toThrow(/batch id/);
    expect(calls).toHaveLength(1);
  });

  it('scrubs the key from provider errors', async () => {
    const { fetcher } = fakeFetcher(() => ({ status: 401, body: 'bad key sk-test-key' }));
    const failure = getBatchStatus(conn(fetcher), 'anthropic', 'b1');
    await expect(failure).rejects.toThrow(/Provider 401/);
    await expect(failure).rejects.not.toThrow(/sk-test-key/);
  });

  it('scrubs the key from network errors and rejects non-object JSON', async () => {
    const throwing: Fetcher = async () => {
      throw new Error('socket closed for sk-test-key');
    };
    await expect(getBatchStatus(conn(throwing), 'anthropic', 'b1')).rejects.not.toThrow(
      /sk-test-key/
    );
    const { fetcher } = fakeFetcher(() => ({ body: '[1]' }));
    await expect(getBatchStatus(conn(fetcher), 'anthropic', 'b1')).rejects.toThrow(/JSON object/);
  });
});

describe('OpenAI batches', () => {
  it('uploads a JSONL file, then creates the batch over it', async () => {
    const { fetcher, calls } = fakeFetcher((req) =>
      req.url.endsWith('/v1/files') ? { body: { id: 'file-1' } } : { body: { id: 'batch_1' } }
    );
    const id = await submitBatch(conn(fetcher), 'openai', [
      { customId: 'case-0', body: { model: 'gpt-6-luna' } },
      { customId: 'case-1', body: { model: 'gpt-6-luna' } },
    ]);
    expect(id).toBe('batch_1');
    expect(calls[0]?.headers.Authorization).toBe('Bearer sk-test-key');
    expect(calls[0]?.headers['Content-Type']).toMatch(/^multipart\/form-data; boundary=/);
    const upload = String(calls[0]?.body);
    expect(upload).toContain('name="purpose"\r\n\r\nbatch');
    expect(upload).toContain(
      '{"custom_id":"case-1","method":"POST","url":"/v1/chat/completions","body":{"model":"gpt-6-luna"}}'
    );
    expect(JSON.parse(String(calls[1]?.body))).toEqual({
      input_file_id: 'file-1',
      endpoint: '/v1/chat/completions',
      completion_window: '24h',
    });
  });

  it('maps every batch status', async () => {
    const status = async (body: Record<string, unknown>) => {
      const { fetcher } = fakeFetcher(() => ({
        body: { request_counts: { total: 4, completed: 2, failed: 1 }, ...body },
      }));
      return getBatchStatus(conn(fetcher), 'openai', 'batch_1');
    };
    expect(await status({ status: 'in_progress' })).toMatchObject({ state: 'running', done: 3 });
    expect(await status({ status: 'completed' })).toMatchObject({ state: 'ended', total: 4 });
    expect(await status({ status: 'cancelled' })).toMatchObject({ state: 'cancelled' });
    expect(await status({ status: 'expired' })).toMatchObject({ state: 'expired' });
    expect(
      await status({ status: 'failed', errors: { data: [{ message: 'invalid model' }] } })
    ).toMatchObject({ state: 'failed', detail: 'invalid model' });
    expect(await status({ status: 'failed' })).not.toHaveProperty('detail');
  });

  it('reads the output and error files', async () => {
    const { fetcher, calls } = fakeFetcher((req) => {
      if (req.url.endsWith('/v1/batches/batch_1')) {
        return { body: { output_file_id: 'file-out', error_file_id: 'file-err' } };
      }
      if (req.url.includes('file-err')) {
        return {
          body: JSON.stringify({
            custom_id: 'case-1',
            response: { status_code: 400, body: { error: { message: 'too long' } } },
          }),
        };
      }
      return {
        body: JSON.stringify({
          custom_id: 'case-0',
          response: {
            status_code: 200,
            body: {
              choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            },
          },
        }),
      };
    });
    const results = await getBatchResults(conn(fetcher), 'openai', 'gpt-6-luna', 'batch_1');
    expect(results['case-0']).toMatchObject({ ok: true, text: 'Hi', stopReason: 'end' });
    expect(results['case-1']?.error?.message).toMatch(/too long/);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.openai.com/v1/batches/batch_1',
      'https://api.openai.com/v1/files/file-err/content',
      'https://api.openai.com/v1/files/file-out/content',
    ]);
    await cancelBatch(conn(fetcher), 'openai', 'batch_1');
    expect(calls.at(-1)?.url).toBe('https://api.openai.com/v1/batches/batch_1/cancel');
  });

  it('reads nothing when the batch has no files yet', async () => {
    const { fetcher, calls } = fakeFetcher(() => ({ body: {} }));
    expect(await getBatchResults(conn(fetcher), 'openai', 'gpt-6-luna', 'b')).toEqual({});
    expect(calls).toHaveLength(1);
  });
});

describe('batch result mapping', () => {
  it('maps Anthropic tool calls and drops them when cut at the cap', () => {
    const message = {
      content: [{ type: 'tool_use', id: 't1', name: 'lookup', input: { q: 'x' } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 5, cache_read_input_tokens: 5, output_tokens: 2 },
    };
    const result = anthropicMessageResult('claude-opus-5-5', message);
    expect(result.toolCalls).toEqual([{ id: 't1', name: 'lookup', input: '{"q":"x"}' }]);
    expect(result.usage).toMatchObject({ promptTokens: 10, cacheReadTokens: 5 });
    expect(
      anthropicMessageResult('claude-opus-5-5', { ...message, stop_reason: 'max_tokens' }).toolCalls
    ).toEqual([]);
    expect(anthropicMessageResult('unknown-model', message).usage?.costUnknown).toBe(true);
    expect(anthropicMessageResult('m', null).ok).toBe(false);
    expect(anthropicMessageResult('m', { content: [] })).toEqual({
      ok: true,
      text: '',
      toolCalls: [],
    });
  });

  it('maps OpenAI refusals, tool calls and cached tokens', () => {
    const refusal = openAiCompletionResult('gpt-6-luna', {
      choices: [{ message: { content: null, refusal: 'No.' }, finish_reason: 'stop' }],
    });
    expect(refusal).toMatchObject({ text: 'No.', stopReason: 'refusal' });
    const tools = openAiCompletionResult('gpt-6-luna', {
      choices: [
        {
          message: {
            tool_calls: [
              { id: 'c1', function: { name: 'f', arguments: '' } },
              { id: 'c2', function: {} },
              'junk',
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 1,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });
    expect(tools.toolCalls).toEqual([{ id: 'c1', name: 'f', input: '{}' }]);
    expect(tools.usage).toMatchObject({ promptTokens: 100, cacheReadTokens: 40 });
    expect(
      openAiCompletionResult('gpt-6-luna', {
        choices: [
          {
            message: { tool_calls: [{ id: 'c1', function: { name: 'f' } }] },
            finish_reason: 'length',
          },
        ],
      }).toolCalls
    ).toEqual([]);
    expect(openAiCompletionResult('m', 'x').ok).toBe(false);
  });

  it('maps batch lines and ignores lines without an id', () => {
    expect(anthropicBatchLine('m', { result: {} })).toBeNull();
    expect(
      anthropicBatchLine('m', { custom_id: 'a', result: { type: 'canceled' } })?.result.error
        ?.message
    ).toMatch(/cancelled/);
    expect(
      anthropicBatchLine('m', { custom_id: 'a', result: { type: 'errored' } })?.result.error
        ?.message
    ).toMatch(/request errored/);
    expect(openAiBatchLine('m', {})).toBeNull();
    expect(
      openAiBatchLine('m', { custom_id: 'a', error: { message: 'expired' } })?.result.error?.message
    ).toMatch(/expired/);
    expect(openAiBatchLine('m', { custom_id: 'a' })?.result.error?.message).toMatch(
      /request errored/
    );
    expect(
      openAiBatchLine('m', { custom_id: 'a', response: { status_code: 500 } })?.result.error
        ?.message
    ).toMatch(/status 500/);
  });

  it('parses JSON lines and skips blank or torn ones', () => {
    expect(parseJsonLines('{"a":1}\n\n{bad\n{"b":2}\n')).toEqual([{ a: 1 }, { b: 2 }]);
  });
});
