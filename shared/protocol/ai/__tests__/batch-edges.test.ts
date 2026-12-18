import type { Fetcher } from '@shared/protocol/types';
import { describe, expect, it } from 'vitest';
import { type BatchConnection, getBatchResults, getBatchStatus } from '../batch';

const answer =
  (route: (url: string) => unknown): Fetcher =>
  async (req) => {
    const body = route(req.url);
    return {
      status: 200,
      statusText: '',
      headers: new Headers(),
      contentLengthHeader: null,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  };
const conn = (fetcher: Fetcher): BatchConnection => ({
  fetcher,
  apiKey: 'sk-test-key',
  signal: new AbortController().signal,
});

describe('batch edges', () => {
  it('reads a status with no request counts as empty', async () => {
    const anthropic = await getBatchStatus(
      conn(answer(() => ({ processing_status: 'in_progress' }))),
      'anthropic',
      'b1'
    );
    expect(anthropic).toEqual({ state: 'running', total: 0, done: 0, failed: 0 });
    const openai = await getBatchStatus(
      conn(answer(() => ({ status: 'validating' }))),
      'openai',
      'b1'
    );
    expect(openai).toEqual({ state: 'running', total: 0, done: 0, failed: 0 });
  });

  it('skips result lines it cannot place', async () => {
    const lines = [
      JSON.stringify({ custom_id: 'case-0', result: { type: 'expired' } }),
      JSON.stringify({ result: { type: 'succeeded' } }),
    ].join('\n');
    const results = await getBatchResults(conn(answer(() => lines)), 'anthropic', 'm', 'b1');
    expect(Object.keys(results)).toEqual(['case-0']);
  });

  it('reports a non-Error transport failure without the key', async () => {
    const throwing: Fetcher = async () => Promise.reject('reset by sk-test-key');
    const failure = getBatchStatus(conn(throwing), 'openai', 'b1');
    await expect(failure).rejects.toThrow(/reset by/);
    await expect(failure).rejects.not.toThrow(/sk-test-key/);
  });
});
