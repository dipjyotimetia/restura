import { listModels } from '@shared/protocol/ai/model-discovery';
import { bedrockControlPlaneBase } from '@shared/protocol/ai/model-discovery-bedrock';
import type { Fetcher, FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';

type Route = { status?: number; json: unknown };

function routeFetcher(byUrl: Record<string, Route>): Fetcher & { mock: { calls: unknown[][] } } {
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
  }) as unknown as Fetcher & { mock: { calls: unknown[][] } };
}

const RUNTIME = 'https://bedrock-runtime.us-west-2.amazonaws.com';
const CONTROL = 'https://bedrock.us-west-2.amazonaws.com';
const FM = `${CONTROL}/foundation-models?byOutputModality=TEXT`;
const PROFILES = `${CONTROL}/inference-profiles?maxResults=1000`;

describe('bedrockControlPlaneBase', () => {
  it('maps runtime hosts to the control plane, FIPS and China included', () => {
    expect(bedrockControlPlaneBase(RUNTIME)).toBe(CONTROL);
    expect(bedrockControlPlaneBase('https://bedrock-runtime-fips.us-east-1.amazonaws.com')).toBe(
      'https://bedrock-fips.us-east-1.amazonaws.com'
    );
    expect(bedrockControlPlaneBase('https://bedrock-runtime.cn-north-1.amazonaws.com.cn')).toBe(
      'https://bedrock.cn-north-1.amazonaws.com.cn'
    );
  });

  it('has no control plane for a proxy or a malformed URL', () => {
    expect(bedrockControlPlaneBase('https://gateway.example.com/bedrock')).toBeUndefined();
    expect(bedrockControlPlaneBase('not a url')).toBeUndefined();
  });
});

describe('Bedrock discovery', () => {
  const foundation = {
    modelSummaries: [
      {
        modelId: 'amazon.nova-pro-v1:0',
        modelName: 'Nova Pro',
        providerName: 'Amazon',
        inputModalities: ['TEXT', 'IMAGE'],
        outputModalities: ['TEXT'],
        inferenceTypesSupported: ['ON_DEMAND'],
        modelLifecycle: { status: 'ACTIVE' },
      },
      // Profile-only and legacy models are not callable by bare id.
      { modelId: 'anthropic.claude-x', inferenceTypesSupported: ['INFERENCE_PROFILE'] },
      {
        modelId: 'old.model',
        inferenceTypesSupported: ['ON_DEMAND'],
        modelLifecycle: { status: 'LEGACY' },
      },
      { modelName: 'no id' },
    ],
  };
  const profiles = {
    inferenceProfileSummaries: [
      { inferenceProfileId: 'us.anthropic.claude-x', inferenceProfileName: 'US Claude X' },
      { inferenceProfileId: 'us.disabled', status: 'DISABLED' },
    ],
  };

  it('lists on-demand models and active inference profiles with a Bearer key', async () => {
    const control = routeFetcher({ [FM]: { json: foundation }, [PROFILES]: { json: profiles } });
    const runtime = routeFetcher({});
    const models = await listModels({
      provider: 'bedrock',
      baseUrl: RUNTIME,
      apiKey: 'bedrock-key',
      fetcher: runtime,
      controlPlaneFetcher: control,
    });
    expect(models.map((m) => m.id)).toEqual(['amazon.nova-pro-v1:0', 'us.anthropic.claude-x']);
    expect(models[0]).toMatchObject({
      label: 'Nova Pro',
      vendor: 'amazon',
      inputModalities: ['text', 'image'],
    });
    expect(runtime.mock.calls).toHaveLength(0);
    const req = control.mock.calls[0]?.[0] as FetcherRequest & { headers: Record<string, string> };
    expect(req.headers.Authorization).toBe('Bearer bedrock-key');
  });

  it('signs control-plane calls with SigV4 for IAM credentials', async () => {
    const control = routeFetcher({ [FM]: { json: foundation }, [PROFILES]: { json: profiles } });
    const awsSigner = vi.fn(async () => ({ authorization: 'AWS4-HMAC-SHA256 signed' }));
    await listModels({
      provider: 'bedrock',
      baseUrl: RUNTIME,
      apiKey: JSON.stringify({ accessKeyId: 'AKIA', secretAccessKey: 'secret' }),
      fetcher: control,
      awsSigner,
    });
    expect(awsSigner).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', url: FM, body: '' }),
      expect.objectContaining({ region: 'us-west-2', service: 'bedrock', accessKeyId: 'AKIA' })
    );
    const req = control.mock.calls[0]?.[0] as FetcherRequest & { headers: Record<string, string> };
    expect(req.headers.authorization).toBe('AWS4-HMAC-SHA256 signed');
    expect(req.headers.Authorization).toBeUndefined();
  });

  it('follows inference-profile pages', async () => {
    const control = routeFetcher({
      [FM]: { json: { modelSummaries: [] } },
      [PROFILES]: {
        json: { inferenceProfileSummaries: [{ inferenceProfileId: 'a' }], nextToken: 'n 2' },
      },
      [`${PROFILES}&nextToken=n%202`]: {
        json: { inferenceProfileSummaries: [{ inferenceProfileId: 'b' }] },
      },
    });
    const models = await listModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher: control });
    expect(models.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('skips malformed entries instead of crashing on odd JSON', async () => {
    const control = routeFetcher({
      [FM]: {
        json: {
          modelSummaries: [
            null,
            'x',
            { modelId: 'no-types', inferenceTypesSupported: 'ON_DEMAND' },
            { modelId: 'ok', inferenceTypesSupported: ['ON_DEMAND'], modelLifecycle: null },
          ],
        },
      },
      [PROFILES]: { json: { inferenceProfileSummaries: 'nope' } },
    });
    const models = await listModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher: control });
    expect(models.map((m) => m.id)).toEqual(['ok']);
    const empty = routeFetcher({ [FM]: { json: null }, [PROFILES]: { json: null } });
    expect(await listModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher: empty })).toEqual([]);
  });

  it('keeps the models when only the profile listing is denied', async () => {
    const control = routeFetcher({
      [FM]: { json: foundation },
      [PROFILES]: { status: 403, json: { message: 'denied' } },
    });
    const models = await listModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher: control });
    expect(models.map((m) => m.id)).toEqual(['amazon.nova-pro-v1:0']);
  });

  it('names the missing permission when listing is denied', async () => {
    const control = routeFetcher({ [FM]: { status: 403, json: { message: 'AccessDenied' } } });
    await expect(
      listModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher: control })
    ).rejects.toThrow(/bedrock:ListFoundationModels.*type a model id/);
  });

  it('returns no models for a Bedrock proxy URL', async () => {
    const fetcher = routeFetcher({});
    expect(
      await listModels({ provider: 'bedrock', baseUrl: 'https://proxy.example.com', fetcher })
    ).toEqual([]);
    expect(fetcher.mock.calls).toHaveLength(0);
  });
});

describe('model limits from the models APIs', () => {
  it('reads Gemini output limits', async () => {
    const fetcher = routeFetcher({
      'https://g.example/v1beta/models?pageSize=1000': {
        json: {
          models: [
            {
              name: 'models/gemini-x',
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        },
      },
    });
    const [model] = await listModels({
      provider: 'gemini',
      baseUrl: 'https://g.example',
      fetcher,
    });
    expect(model).toMatchObject({ contextLength: 1_048_576, maxOutputTokens: 65_536 });
  });

  it('fills limits OpenAI leaves out from the built-in table, Azure included', async () => {
    const openai = routeFetcher({
      'https://o.example/v1/models': { json: { data: [{ id: 'gpt-6-luna' }, { id: 'unknown' }] } },
    });
    const models = await listModels({
      provider: 'openai',
      baseUrl: 'https://o.example',
      fetcher: openai,
    });
    expect(models.find((m) => m.id === 'gpt-6-luna')?.contextLength).toBe(1_050_000);
    expect(models.find((m) => m.id === 'unknown')?.contextLength).toBeUndefined();

    const azure = routeFetcher({
      'https://a.example/openai/v1/models': { json: { data: [{ id: 'gpt-6-luna' }] } },
    });
    const [deployed] = await listModels({
      provider: 'azure-openai',
      baseUrl: 'https://a.example',
      fetcher: azure,
    });
    expect(deployed?.contextLength).toBe(1_050_000);
  });

  it('never replaces a limit the provider reported', async () => {
    const fetcher = routeFetcher({
      'https://api.anthropic.example/v1/models?limit=1000': {
        json: {
          data: [{ id: 'claude-sonnet-5-5', max_input_tokens: 500_000 }, { id: 'claude-opus-5-5' }],
        },
      },
    });
    const models = await listModels({
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.example',
      fetcher,
    });
    const sonnet = models.find((m) => m.id === 'claude-sonnet-5-5');
    expect(sonnet?.contextLength).toBe(500_000);
    expect(sonnet?.maxOutputTokens).toBe(128_000);
    expect(models.find((m) => m.id === 'claude-opus-5-5')?.maxOutputTokens).toBe(128_000);
  });
});
