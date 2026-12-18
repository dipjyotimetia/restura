import { listBedrockModels } from '@shared/protocol/ai/model-discovery-bedrock';
import type { Fetcher, FetcherRequest, FetcherResponse } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';

type Route = { status?: number; json?: unknown; throws?: Error };

function routeFetcher(byUrl: Record<string, Route>): Fetcher {
  return vi.fn(async (req: FetcherRequest): Promise<FetcherResponse> => {
    const match = byUrl[req.url];
    if (match?.throws) throw match.throws;
    const status = match?.status ?? (match ? 200 : 404);
    return {
      status,
      statusText: String(status),
      headers: new Headers(),
      contentLengthHeader: null,
      text: async () => JSON.stringify(match?.json ?? { error: 'not found' }),
    };
  }) as unknown as Fetcher;
}

const RUNTIME = 'https://bedrock-runtime.eu-central-1.amazonaws.com';
const CONTROL = 'https://bedrock.eu-central-1.amazonaws.com';
const FM = `${CONTROL}/foundation-models?byOutputModality=TEXT`;
const PROFILES = `${CONTROL}/inference-profiles?maxResults=1000`;

describe('listBedrockModels edges', () => {
  it('skips profiles with no id or an inactive status, and odd profile pages', async () => {
    const fetcher = routeFetcher({
      [FM]: { json: { modelSummaries: [] } },
      [PROFILES]: {
        json: {
          inferenceProfileSummaries: [
            { inferenceProfileId: '' },
            { inferenceProfileId: 7 },
            { inferenceProfileId: 'old', status: 'LEGACY' },
            { inferenceProfileId: 'eu.live', status: 'ACTIVE', inferenceProfileName: 'EU live' },
          ],
          nextToken: 'same',
        },
      },
      [`${PROFILES}&nextToken=same`]: { json: 'not an object' },
    });
    const models = await listBedrockModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher });
    expect(models).toEqual([{ id: 'eu.live', label: 'EU live' }]);
  });

  it('stops paging when the provider repeats its token', async () => {
    const fetcher = routeFetcher({
      [FM]: { json: { modelSummaries: [] } },
      [PROFILES]: {
        json: { inferenceProfileSummaries: [{ inferenceProfileId: 'a' }], nextToken: 't' },
      },
      [`${PROFILES}&nextToken=t`]: {
        json: { inferenceProfileSummaries: [{ inferenceProfileId: 'b' }], nextToken: 't' },
      },
    });
    const models = await listBedrockModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher });
    expect(models.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('reads every model field and lower-cases the vendor and modalities', async () => {
    const fetcher = routeFetcher({
      [FM]: {
        json: {
          modelSummaries: [
            {
              modelId: 'anthropic.claude',
              modelName: 'Claude',
              providerName: 'Anthropic',
              inputModalities: ['TEXT', 'IMAGE'],
              outputModalities: ['TEXT'],
              inferenceTypesSupported: ['ON_DEMAND'],
              modelLifecycle: { status: 'ACTIVE' },
            },
            {
              modelId: 'gone',
              inferenceTypesSupported: ['ON_DEMAND'],
              modelLifecycle: { status: 'LEGACY' },
            },
            { modelId: 'profile-only', inferenceTypesSupported: ['INFERENCE_PROFILE'] },
            { modelId: '', inferenceTypesSupported: ['ON_DEMAND'] },
          ],
        },
      },
      [PROFILES]: { json: {} },
    });
    const models = await listBedrockModels({
      provider: 'bedrock',
      baseUrl: RUNTIME,
      apiKey: 'bedrock-api-key',
      fetcher,
    });
    expect(models).toEqual([
      {
        id: 'anthropic.claude',
        label: 'Claude',
        vendor: 'anthropic',
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
      },
    ]);
  });

  it('fails when profiles fail and there are no models, without a permission hint for a 500', async () => {
    const fetcher = routeFetcher({
      [FM]: { json: { modelSummaries: [] } },
      [PROFILES]: { status: 500, json: { message: 'boom' } },
    });
    const failure = listBedrockModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher });
    await expect(failure).rejects.toThrow();
    await expect(failure).rejects.not.toThrow(/ListFoundationModels/);
  });

  it('passes a stop through even when models were found', async () => {
    const abort = Object.assign(new Error('stopped'), { name: 'AbortError' });
    const fetcher = routeFetcher({
      [FM]: {
        json: { modelSummaries: [{ modelId: 'm', inferenceTypesSupported: ['ON_DEMAND'] }] },
      },
      [PROFILES]: { throws: abort },
    });
    await expect(
      listBedrockModels({ provider: 'bedrock', baseUrl: RUNTIME, fetcher })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
