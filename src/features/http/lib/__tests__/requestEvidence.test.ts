import { applyPathVariables } from '@shared/protocol/path-variables';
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
    variables: {},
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

  it('masks secret values in text that was resolved before it got here', () => {
    const secret = 'hun"ter 2';
    const { url, headers } = build({
      url: `https://api.test/${encodeURIComponent(secret)}/graphql`,
      // A GraphQL GET row: no `{{token}}` is left in it.
      queryRows: [row('variables', JSON.stringify({ k: secret }))],
      queryPairs: [['variables', JSON.stringify({ k: secret }), true]],
      headers: { 'X-Nested': `id ${secret}` },
      secretNames: ['apiSecret'],
      variables: { apiSecret: secret, plain: 'items' },
    });
    expect(decodeURIComponent(url)).toBe(
      'https://api.test/[REDACTED]/graphql?variables={"k":"[REDACTED]"}'
    );
    expect(headers['X-Nested']).toBe('id [REDACTED]');
  });

  it('keeps a typed row whose name matches an API key that has no value', () => {
    const { url } = build({
      queryRows: [row('k', 'v')],
      queryPairs: [['k', 'v']],
      auth: { type: 'api-key', apiKey: { key: 'k', value: '', in: 'query' } },
    });
    expect(url).toBe('https://api.test/items?k=v');
  });

  it('masks a path variable in the encoding the URL builder gave it', () => {
    const variables = { k: 'ab+/cd 12==' };
    for (const encode of [true, false]) {
      const url = applyPathVariables(
        'https://api.test/u/:id',
        [{ id: 'p', key: 'id', value: variables.k, enabled: true }],
        { resolve: (row) => row.value, encode }
      );
      expect(build({ url, secretNames: ['k'], variables }).url).toBe(
        'https://api.test/u/[REDACTED]'
      );
    }
  });

  it('masks a secret that holds another variable, and a short one next to it', () => {
    const { url } = build({
      url: 'https://api.test/sk-prod-abc/E',
      secretNames: ['s', 'short'],
      variables: { s: 'sk-{{env}}-abc', env: 'prod', short: 'E' },
      resolve: (text) => (text === '{{s}}' ? 'sk-prod-abc' : text === '{{short}}' ? 'E' : text),
    });
    expect(url).toBe('https://api.test/[REDACTED]/[REDACTED]');
  });

  it('masks a secret used as a parameter or header name', () => {
    const { url, headers } = build({
      queryRows: [row('sas-token-1', '')],
      queryPairs: [['sas-token-1', '']],
      headers: { 'sas-token-1': 'x' },
      secretNames: ['sas'],
      variables: { sas: 'sas-token-1' },
    });
    expect(url).not.toContain('sas-token-1');
    expect(Object.keys(headers)).toEqual(['[REDACTED]']);
  });
});
