import './setup';
import * as fsp from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { getRequestLogHistory, logRequest } from '../lifecycle/request-logger';

const entry = (i: number, error?: string) => ({
  ts: i,
  method: 'GET',
  url: `https://h.test/p?token=secret${i}`,
  status: 200,
  durationMs: 1,
  protocol: 'http' as const,
  ...(error ? { error } : {}),
});

describe('request logger', () => {
  it('redacts url query and error text, and reads history', async () => {
    logRequest(entry(1, 'failed Bearer abcdefghijklmnop'));
    await new Promise((r) => setTimeout(r, 100));
    const hist = await getRequestLogHistory(10);
    const last = hist[hist.length - 1];
    expect(last?.url).toBe('https://h.test/p');
    expect(last?.error).not.toContain('abcdefghijklmnop');
    const raw = await fsp.readFile('/tmp/test-userData/logs/requests.jsonl', 'utf8');
    expect(raw).not.toContain('secret1');
  });
});
