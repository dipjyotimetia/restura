import type { Fetcher, FetcherRequest } from '@shared/protocol/types';
import type { HttpRequest } from '@shared/types';
import { describe, expect, it } from 'vitest';
import { executeHttp } from '../http';

async function send(request: HttpRequest, literal: boolean): Promise<FetcherRequest | undefined> {
  const sent: FetcherRequest[] = [];
  const fetcher: Fetcher = async (req) => {
    sent.push(req);
    return {
      status: 200,
      statusText: 'OK',
      headers: {},
      text: async () => '',
      arrayBuffer: async () => new ArrayBuffer(0),
      contentLengthHeader: '0',
    };
  };
  const outcome = await executeHttp(
    { relativePath: 'r', folderPath: [], type: 'http', request },
    { vars: { v: 'x' }, timeoutMs: 5000, allowLocalhost: false, fetcher, literal }
  );
  expect(outcome.errorMessage).toBeUndefined();
  return sent[0];
}

const request: HttpRequest = {
  id: 'r',
  name: 'r',
  type: 'http',
  method: 'POST',
  url: 'https://api.example.com/items/{{v}}',
  headers: [{ id: 'h', key: 'X-Trace', value: '{{$timestamp}}', enabled: true }],
  params: [],
  body: { type: 'text', raw: '{"note":"{{v}} {{$randomInt}} {{handle:abc}}"}' },
  auth: { type: 'none' },
};

describe('executeHttp literal mode (Arazzo steps)', () => {
  it('sends {{…}} text as data: no variables, no dynamic helpers, no handle refusal', async () => {
    const sent = await send(request, true);
    expect(sent?.url).toBe('https://api.example.com/items/%7B%7Bv%7D%7D');
    expect((sent?.headers as Record<string, string>)['X-Trace']).toBe('{{$timestamp}}');
    expect(String(sent?.body)).toBe('{"note":"{{v}} {{$randomInt}} {{handle:abc}}"}');
  });
});
