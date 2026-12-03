import { describe, expect, it, vi } from 'vitest';
import { executeHttpProxy } from './http-proxy';
import type { Fetcher } from './types';

const hangingFetcher: Fetcher = (req) =>
  new Promise((_, reject) => {
    req.signal.addEventListener('abort', () => reject(new Error('aborted')));
  });

describe('executeHttpProxy buffered abort (P-9)', () => {
  it('reports a caller abort as 499, not a 504 timeout', async () => {
    const ac = new AbortController();
    const pending = executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 5000 },
      hangingFetcher,
      { allowLocalhost: false, signal: ac.signal }
    );
    ac.abort();
    const r = await pending;
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(499);
      expect(r.payload).toEqual({ error: 'Request aborted' });
    }
  });

  it('still reports a real timeout as 504', async () => {
    const r = await executeHttpProxy(
      { method: 'GET', url: 'https://example.com/', timeout: 30 },
      hangingFetcher,
      { allowLocalhost: false }
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(504);
  });
});

describe('executeHttpProxy decoded-body headers (P-2)', () => {
  const run = async (
    headers: Record<string, string>,
    method = 'GET',
    status = 200,
    bodyNotice?: string
  ) => {
    const fetcher: Fetcher = vi.fn(async () => ({
      status,
      statusText: 'OK',
      headers,
      text: async () => '{"ok":true}',
      contentLengthHeader: null,
      ...(bodyNotice ? { bodyNotice } : {}),
    }));
    const r = await executeHttpProxy(
      { method, url: 'https://example.com/', timeout: 1000 },
      fetcher,
      {
        allowLocalhost: false,
      }
    );
    if (!r.ok) throw new Error('expected ok');
    return r.response.headers;
  };

  it('drops content-encoding and content-length for a decoded gzip body', async () => {
    const h = await run({
      'content-type': 'application/json',
      'Content-Encoding': 'gzip',
      'content-length': '31',
    });
    expect(h['content-encoding']).toBeUndefined();
    expect(h['Content-Encoding']).toBeUndefined();
    expect(h['content-length']).toBeUndefined();
    expect(h['content-type']).toBe('application/json');
  });

  it('handles an ordered coding list', async () => {
    const h = await run({ 'content-encoding': 'deflate, gzip', 'content-length': '9' });
    expect(h['content-encoding']).toBeUndefined();
  });

  it('keeps the headers when a coding was not decoded or no body applies', async () => {
    expect((await run({ 'content-encoding': 'compress' }))['content-encoding']).toBe('compress');
    expect((await run({ 'content-encoding': 'gzip' }, 'HEAD'))['content-encoding']).toBe('gzip');
    expect(
      (await run({ 'content-encoding': 'gzip' }, 'GET', 200, 'left raw'))['content-encoding']
    ).toBe('gzip');
  });
});
