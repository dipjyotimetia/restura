import { listModels, testConnection } from '@shared/protocol/ai/model-discovery';
import type { Fetcher, FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';

function jsonFetcher(byUrl: Record<string, { status?: number; json: unknown }>): Fetcher {
  return vi.fn(async (req: FetcherRequest): Promise<FetcherResponse> => {
    const match = byUrl[req.url];
    const status = match?.status ?? (match ? 200 : 404);
    return {
      status,
      statusText: String(status),
      headers: new Headers(),
      contentLengthHeader: null,
      text: async () => JSON.stringify(match?.json ?? { error: 'not found' }),
    };
  });
}

describe('listModels timeout', () => {
  // A server that accepts the connection and never answers.
  const hangingFetcher: Fetcher = (req: FetcherRequest) =>
    new Promise<FetcherResponse>((_resolve, reject) => {
      req.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });

  it('gives up on a hung server instead of waiting forever', async () => {
    await expect(
      listModels({
        provider: 'ollama',
        baseUrl: 'http://localhost:11434',
        fetcher: hangingFetcher,
        timeoutMs: 20,
      })
    ).rejects.toThrow(/timed out after 20ms/);
  });

  it('reports a caller abort as an abort, not a timeout', async () => {
    const controller = new AbortController();
    const pending = listModels({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434',
      fetcher: hangingFetcher,
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
  });
});

describe('listModels', () => {
  it('discovers Ollama models via GET /api/tags', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:11434/api/tags': {
        json: { models: [{ name: 'llama3.2:latest' }, { name: 'qwen2.5-coder' }] },
      },
    });
    const models = await listModels({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434/',
      fetcher,
    });
    expect(models.map((m) => m.id)).toEqual(['llama3.2:latest', 'qwen2.5-coder']);
    // GET, not POST.
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    expect(req.method).toBe('GET');
  });

  it('discovers OpenAI-compatible models via GET /v1/models and sorts them', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:1234/v1/models': {
        json: { data: [{ id: 'mistral' }, { id: 'gemma' }] },
      },
    });
    const models = await listModels({
      provider: 'openai-compatible',
      baseUrl: 'http://localhost:1234',
      apiKey: 'sk-x',
      fetcher,
    });
    expect(models.map((m) => m.id)).toEqual(['gemma', 'mistral']);
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    expect((req.headers as Record<string, string>).Authorization).toBe('Bearer sk-x');
  });

  it('discovers OpenRouter models with rich metadata (label, context, modality, pricing)', async () => {
    const fetcher = jsonFetcher({
      'https://openrouter.ai/api/v1/models': {
        json: {
          data: [
            {
              id: 'anthropic/claude-3.5-sonnet',
              name: 'Claude 3.5 Sonnet',
              description: 'Smart, efficient model for everyday tasks.',
              context_length: 200000,
              modality: 'text+image->text',
              input_modalities: ['text', 'image'],
              output_modalities: ['text'],
              pricing: { prompt: '0.000003', completion: '0.000015' },
              created: '2024-10-22T00:00:00.000Z',
            },
            {
              id: 'openai/gpt-4o-mini',
              name: 'GPT-4o mini',
              context_length: 128000,
              modality: 'text+image->text',
              pricing: { prompt: '0.00000015', completion: '0.0000006' },
            },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
      // Deliberately no apiKey — the public catalog works anonymously.
      fetcher,
    });
    expect(models).toHaveLength(2);
    const sonnet = models.find((m) => m.id === 'anthropic/claude-3.5-sonnet')!;
    expect(sonnet.label).toBe('Claude 3.5 Sonnet');
    expect(sonnet.contextLength).toBe(200000);
    expect(sonnet.modality).toBe('text+image->text');
    // Pricing is converted from per-token to per-million-token USD.
    expect(sonnet.pricing?.promptPerMTokUSD).toBeCloseTo(3);
    expect(sonnet.pricing?.completionPerMTokUSD).toBeCloseTo(15);
    expect(sonnet.createdAt).toBe('2024-10-22T00:00:00.000Z');
    const gpt = models.find((m) => m.id === 'openai/gpt-4o-mini')!;
    expect(gpt.label).toBe('GPT-4o mini');
    expect(gpt.contextLength).toBe(128000);
    expect(gpt.pricing?.promptPerMTokUSD).toBeCloseTo(0.15);
    expect(gpt.pricing?.completionPerMTokUSD).toBeCloseTo(0.6);
    // Sorted by human label, not id: "Claude 3.5 Sonnet" < "GPT-4o mini".
    expect(models.map((m) => m.label)).toEqual(['Claude 3.5 Sonnet', 'GPT-4o mini']);
    // No Authorization header — public catalog.
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    expect((req.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('OpenRouter discovery parses cache-read and cache-write prices per million tokens', async () => {
    const fetcher = jsonFetcher({
      'https://openrouter.ai/api/v1/models': {
        json: {
          data: [
            {
              id: 'anthropic/claude-sonnet',
              name: 'Claude Sonnet',
              pricing: {
                prompt: '0.000003',
                completion: '0.000015',
                input_cache_read: '0.0000003',
                input_cache_write: '0.00000375',
              },
            },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
      fetcher,
    });
    expect(models[0]?.pricing?.cacheReadPerMTokUSD).toBeCloseTo(0.3);
    expect(models[0]?.pricing?.cacheWritePerMTokUSD).toBeCloseTo(3.75);
  });

  it('OpenRouter discovery omits pricing when the per-token strings are absent', async () => {
    const fetcher = jsonFetcher({
      'https://openrouter.ai/api/v1/models': {
        json: {
          data: [{ id: 'free/model', name: 'Free Model', context_length: 8000 }],
        },
      },
    });
    const models = await listModels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
      fetcher,
    });
    expect(models[0]?.pricing).toBeUndefined();
    expect(models[0]?.label).toBe('Free Model');
    expect(models[0]?.contextLength).toBe(8000);
  });

  it('OpenRouter discovery tolerates malformed pricing strings (drops them, keeps the model)', async () => {
    const fetcher = jsonFetcher({
      'https://openrouter.ai/api/v1/models': {
        json: {
          data: [
            { id: 'a/model', name: 'A Model', pricing: { prompt: 'not-a-number' } },
            { id: 'b/model', name: 'B Model', pricing: { prompt: '-5' } },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api',
      fetcher,
    });
    // Both models survive; the bogus pricing values are dropped.
    expect(models.map((m) => m.id).sort()).toEqual(['a/model', 'b/model']);
    expect(models.every((m) => m.pricing === undefined)).toBe(true);
  });

  it('throws on a non-2xx discovery response', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:11434/api/tags': { status: 500, json: { error: 'down' } },
    });
    await expect(
      listModels({ provider: 'ollama', baseUrl: 'http://localhost:11434', fetcher })
    ).rejects.toThrow(/discovery failed/i);
  });

  it('discovers OpenAI models and captures `created` (epoch s) + `owned_by` (vendor)', async () => {
    const fetcher = jsonFetcher({
      'https://api.openai.com/v1/models': {
        json: {
          data: [
            { id: 'gpt-4o', created: 1715000000, owned_by: 'openai' },
            { id: 'o1', created: 1734000000, owned_by: 'openai' },
            { id: 'ft:gpt-4o:org:custom:abc', created: 1715000123, owned_by: 'org-foo' },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test',
      fetcher,
    });
    // Sorted by id (no label): ft: < gpt-4o < o1
    expect(models.map((m) => m.id)).toEqual(['ft:gpt-4o:org:custom:abc', 'gpt-4o', 'o1']);
    // `created` is an epoch second; verify it normalises to an ISO timestamp.
    const gpt4o = models.find((m) => m.id === 'gpt-4o')!;
    expect(gpt4o.vendor).toBe('openai');
    expect(gpt4o.createdAt).toBe(new Date(1715000000 * 1000).toISOString());
    // The fine-tuned model surfaces the org owner.
    const ft = models.find((m) => m.id === 'ft:gpt-4o:org:custom:abc')!;
    expect(ft.vendor).toBe('org-foo');
    // Sent as Bearer.
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    expect((req.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
  });

  it('follows Anthropic pagination (has_more / last_id) up to a page cap', async () => {
    const fetcher = jsonFetcher({
      'https://api.anthropic.com/v1/models?limit=1000': {
        json: { data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' },
      },
      'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-a': {
        json: { data: [{ id: 'claude-b' }], has_more: false, last_id: 'claude-b' },
      },
    });
    const models = await listModels({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      fetcher,
    });
    expect(models.map((m) => m.id).sort()).toEqual(['claude-a', 'claude-b']);

    // A server that always says has_more stops at the cap instead of looping.
    let calls = 0;
    const endless: Fetcher = vi.fn(async (): Promise<FetcherResponse> => {
      calls += 1;
      const body = { data: [{ id: `m-${calls}` }], has_more: true, last_id: `m-${calls}` };
      return {
        status: 200,
        statusText: '200',
        headers: new Headers(),
        contentLengthHeader: null,
        text: async () => JSON.stringify(body),
      };
    });
    const capped = await listModels({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      fetcher: endless,
    });
    expect(calls).toBeLessThanOrEqual(10);
    expect(capped.length).toBe(calls);
  });

  it('discovers Anthropic models and uses `display_name` as label, `created_at` as ISO', async () => {
    const fetcher = jsonFetcher({
      'https://api.anthropic.com/v1/models?limit=1000': {
        json: {
          data: [
            {
              id: 'claude-3-5-sonnet-20241022',
              display_name: 'Claude 3.5 Sonnet (20241022)',
              created_at: '2024-10-22T00:00:00Z',
            },
            {
              id: 'claude-3-haiku-20240307',
              display_name: 'Claude 3 Haiku',
              created_at: '2024-03-07T00:00:00Z',
            },
          ],
          has_more: false,
        },
      },
    });
    const models = await listModels({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      fetcher,
    });
    // Sorted by display name: "Claude 3 Haiku" < "Claude 3.5 Sonnet (20241022)".
    expect(models.map((m) => m.label)).toEqual(['Claude 3 Haiku', 'Claude 3.5 Sonnet (20241022)']);
    const sonnet = models.find((m) => m.id === 'claude-3-5-sonnet-20241022')!;
    expect(sonnet.vendor).toBe('anthropic');
    expect(sonnet.createdAt).toBe('2024-10-22T00:00:00Z');
    // Anthropic uses `x-api-key`, not `Authorization`. The header set is
    // the only way callers can tell an Anthropic request from OpenAI's.
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    const headers = req.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers.Authorization).toBeUndefined();
  });

  it('reads context window and output cap from the Anthropic Models API', async () => {
    const fetcher = jsonFetcher({
      'https://api.anthropic.com/v1/models?limit=1000': {
        json: {
          data: [
            {
              id: 'claude-haiku-5-5',
              display_name: 'Claude Haiku 5.5',
              max_input_tokens: 1_000_000,
              max_tokens: 128_000,
            },
            { id: 'claude-odd', max_input_tokens: 'lots', max_tokens: -1 },
          ],
          has_more: false,
        },
      },
    });
    const models = await listModels({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      fetcher,
    });
    const haiku = models.find((m) => m.id === 'claude-haiku-5-5')!;
    expect(haiku.contextLength).toBe(1_000_000);
    expect(haiku.maxOutputTokens).toBe(128_000);
    const odd = models.find((m) => m.id === 'claude-odd')!;
    expect(odd.contextLength).toBeUndefined();
    expect(odd.maxOutputTokens).toBeUndefined();
  });

  it('discovers Ollama models with rich `details` block (family, parameterSize, quantization)', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:11434/api/tags': {
        json: {
          models: [
            {
              name: 'llama3.2:3b',
              modified_at: '2024-12-01T10:30:00.000Z',
              size: 2_019_000_000,
              digest: 'sha256:abcd',
              details: {
                format: 'gguf',
                family: 'llama',
                families: ['llama'],
                parameter_size: '3.2B',
                quantization_level: 'Q4_K_M',
              },
            },
            {
              name: 'qwen2.5-coder:7b',
              modified_at: '2024-11-15T00:00:00.000Z',
              size: 4_400_000_000,
              details: {
                family: 'qwen2',
                parameter_size: '7B',
                quantization_level: 'Q4_0',
              },
            },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434',
      fetcher,
    });
    expect(models).toHaveLength(2);
    const llama = models.find((m) => m.id === 'llama3.2:3b')!;
    expect(llama.family).toBe('llama');
    expect(llama.parameterSize).toBe('3.2B');
    expect(llama.quantizationLevel).toBe('Q4_K_M');
    // Family is the vendor fallback when no upstream name exists.
    expect(llama.vendor).toBe('llama');
    expect(llama.sizeBytes).toBe(2_019_000_000);
    expect(llama.modifiedAt).toBe('2024-12-01T10:30:00.000Z');
    const qwen = models.find((m) => m.id === 'qwen2.5-coder:7b')!;
    expect(qwen.parameterSize).toBe('7B');
    expect(qwen.quantizationLevel).toBe('Q4_0');
    expect(qwen.vendor).toBe('qwen2');
  });

  it('OpenAI-compatible discovery accepts `display_name` as label but ignores everything else', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:1234/v1/models': {
        json: {
          data: [
            { id: 'gpt-4o-mini', display_name: 'GPT-4o mini' },
            { id: 'custom-model' }, // no display_name — keeps id as label fallback
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'openai-compatible',
      baseUrl: 'http://localhost:1234',
      fetcher,
    });
    // Sorted by label: "custom-model" < "GPT-4o mini"
    expect(models.map((m) => m.label ?? m.id)).toEqual(['custom-model', 'GPT-4o mini']);
    // No vendor / no context / no pricing — the gateway didn't provide them.
    for (const m of models) {
      expect(m.vendor).toBeUndefined();
      expect(m.contextLength).toBeUndefined();
      expect(m.pricing).toBeUndefined();
    }
  });

  it('discovers HuggingFace models via GET /v1/models and derives the vendor from the org segment', async () => {
    const fetcher = jsonFetcher({
      'https://router.huggingface.co/v1/models': {
        json: {
          data: [
            {
              id: 'meta-llama/Llama-3.3-70B-Instruct',
              name: 'Llama 3.3 70B Instruct',
              context_length: 128000,
              created: 1735689600,
            },
            { id: 'Qwen/Qwen2.5-72B-Instruct' },
            { id: 'bare-model' },
          ],
        },
      },
    });
    const models = await listModels({
      provider: 'huggingface',
      baseUrl: 'https://router.huggingface.co',
      apiKey: 'hf_test',
      fetcher,
    });
    expect(models).toHaveLength(3);
    const llama = models.find((m) => m.id === 'meta-llama/Llama-3.3-70B-Instruct')!;
    // `name` is preferred over the id as the human label.
    expect(llama.label).toBe('Llama 3.3 70B Instruct');
    expect(llama.contextLength).toBe(128000);
    // Vendor derived from the first slash segment.
    expect(llama.vendor).toBe('meta-llama');
    // `created` (epoch seconds) normalised to ISO.
    expect(llama.createdAt).toBe(new Date(1735689600 * 1000).toISOString());
    const qwen = models.find((m) => m.id === 'Qwen/Qwen2.5-72B-Instruct')!;
    expect(qwen.vendor).toBe('Qwen');
    // No `name` — label falls back to undefined (UI shows the id).
    expect(qwen.label).toBeUndefined();
    // A bare id with no slash segment has no vendor chip.
    const bare = models.find((m) => m.id === 'bare-model')!;
    expect(bare.vendor).toBeUndefined();
    // Sorted by lowercased label-or-id: "bare-model" < "llama 3.3 70b instruct"
    // < "qwen/qwen2.5-72b-instruct" (the id is the fallback sort key when no label).
    expect(models.map((m) => m.label ?? m.id)).toEqual([
      'bare-model',
      'Llama 3.3 70B Instruct',
      'Qwen/Qwen2.5-72B-Instruct',
    ]);
    // Auth is sent as Bearer (HuggingFace token).
    const req = (fetcher as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as FetcherRequest;
    expect((req.headers as Record<string, string>).Authorization).toBe('Bearer hf_test');
  });

  it('HuggingFace discovery tolerates ISO `created` strings', async () => {
    const fetcher = jsonFetcher({
      'https://router.huggingface.co/v1/models': {
        json: {
          data: [{ id: 'org/model', created: '2025-01-01T00:00:00Z' }],
        },
      },
    });
    const models = await listModels({
      provider: 'huggingface',
      baseUrl: 'https://router.huggingface.co',
      apiKey: 'hf_test',
      fetcher,
    });
    expect(models[0]?.createdAt).toBe('2025-01-01T00:00:00Z');
  });
});

describe('testConnection', () => {
  it('returns ok with a model count on success', async () => {
    const fetcher = jsonFetcher({
      'http://localhost:11434/api/tags': { json: { models: [{ name: 'llama3.2' }] } },
    });
    const result = await testConnection({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434',
      fetcher,
    });
    expect(result).toEqual({ ok: true, modelCount: 1 });
  });

  it('returns ok:false with an error message on failure', async () => {
    const fetcher = jsonFetcher({});
    const result = await testConnection({
      provider: 'ollama',
      baseUrl: 'http://localhost:11434',
      fetcher,
    });
    expect(result.ok).toBe(false);
  });

  it('finds the models of a base URL that already ends in /v1', async () => {
    const fetcher = jsonFetcher({
      'http://127.0.0.1:1234/v1/models': { json: { data: [{ id: 'm' }] } },
    });
    const result = await testConnection({
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:1234/v1',
      fetcher,
    });
    expect(result).toEqual({ ok: true, modelCount: 1 });
  });
});
