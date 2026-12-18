import { fetchJson } from '@shared/protocol/ai/model-discovery-http';
import type { Fetcher, FetcherRequest } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';

const okFetcher = () =>
  vi.fn(async (_req: FetcherRequest) => ({
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    contentLengthHeader: null,
    text: async () => '{"data":[]}',
  })) as unknown as Fetcher & { mock: { calls: [FetcherRequest][] } };

describe('fetchJson auth and failures', () => {
  it('sends each provider its own key header', async () => {
    for (const [provider, header] of [
      ['azure-openai', 'api-key'],
      ['gemini', 'x-goog-api-key'],
    ] as const) {
      const fetcher = okFetcher();
      await fetchJson('https://models.example.com', {
        provider,
        baseUrl: 'x',
        apiKey: 'k1',
        fetcher,
      });
      expect(fetcher.mock.calls[0]?.[0].headers).toMatchObject({ [header]: 'k1' });
    }
  });

  it('scrubs the key from a non-Error transport failure', async () => {
    const fetcher: Fetcher = async () => Promise.reject('refused with k-secret-123');
    const failure = fetchJson('https://models.example.com', {
      provider: 'openai',
      baseUrl: 'x',
      apiKey: 'k-secret-123',
      fetcher,
    });
    await expect(failure).rejects.toThrow(/refused with/);
    await expect(failure).rejects.not.toThrow(/k-secret-123/);
  });
});
