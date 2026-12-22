import { describe, expect, it } from 'vitest';
import type { KeyValue } from '@/types';
import { buildRequestEvidence, type RequestEvidenceInput } from '../requestEvidence';

const row = (key: string, value: string, extra: Partial<KeyValue> = {}): KeyValue => ({
  id: key,
  key,
  value,
  enabled: true,
  ...extra,
});

const build = (input: Partial<RequestEvidenceInput>) =>
  buildRequestEvidence({
    url: 'https://api.test/items',
    queryRows: [],
    queryPairs: [],
    params: {},
    headers: {},
    headerRows: [],
    auth: undefined,
    secretNames: [],
    encode: true,
    ...input,
  });

describe('buildRequestEvidence', () => {
  it('puts the sent query into the URL', () => {
    const { url } = build({
      queryRows: [row('off', 'x', { enabled: false }), row('page', '2')],
      queryPairs: [['page', '2']],
    });
    expect(url).toBe('https://api.test/items?page=2');
  });

  it('masks query and header values that came from a secret variable', () => {
    const { url, headers } = build({
      queryRows: [row('who', '{{apiSecret}}')],
      queryPairs: [['who', 'hunter2']],
      headers: { 'X-Who': 'hunter2', 'X-Plain': 'yes' },
      headerRows: [row('X-Who', '{{apiSecret}}'), row('X-Plain', 'yes')],
      secretNames: ['apiSecret'],
    });
    expect(url).not.toContain('hunter2');
    expect(headers['X-Who']).not.toContain('hunter2');
    expect(headers['X-Plain']).toBe('yes');
  });

  it('masks an API key whatever its name, and lists it once', () => {
    const { url } = build({
      queryRows: [row('zz', 'typed')],
      queryPairs: [['zz', 'typed']],
      params: { zz: 'k-123' },
      auth: { type: 'api-key', apiKey: { key: 'zz', value: 'k-123', in: 'query' } },
    });
    expect(url).not.toContain('k-123');
    expect(url.match(/zz=/g)).toHaveLength(1);
  });

  it('masks an API key header', () => {
    const { headers } = build({
      headers: { 'X-Zz': 'k-123' },
      auth: { type: 'api-key', apiKey: { key: 'X-Zz', value: 'k-123', in: 'header' } },
    });
    expect(headers['X-Zz']).not.toContain('k-123');
  });
});
