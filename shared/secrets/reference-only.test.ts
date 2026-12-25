import { describe, expect, it } from 'vitest';
import { countPostmanBagInlineSecrets, redactPostmanBag } from '../collections/postman/redaction';
import { redactSecretsDeep } from '../mcp-server/redaction';
import type { AuthConfig, Collection } from '../types';
import { countCollectionInlineSecrets, redactCollectionSecrets } from './collection-redaction';
import { isLiteralValue, isReferenceOnly } from './reference-only';
import { holdsPlaintext, redactSecret } from './secret-ref';
import { redactOcStdioEnv } from './stdio-env-redaction';

const REFERENCES = [
  '{{token}}',
  ' {{ my token }} ',
  '{{a}}{{b}}',
  '{{user}}:{{pass}}',
  'Bearer {{token}}',
  'basic {{credentials}}',
];
const LITERALS = [
  'sk-live-1',
  'Bearer sk-live-1',
  '{{a}}x',
  'x{{a}}',
  'Bearer {{token}} sk',
  'hunter2 {{token}}',
  '{{}}',
  '{{ }}',
  '{{a\nb}}',
  'Bearer',
];

describe('isReferenceOnly', () => {
  it.each(REFERENCES)('%j names a secret and holds none', (value) => {
    expect(isReferenceOnly(value)).toBe(true);
    expect(isLiteralValue(value)).toBe(false);
    expect(redactSecret(value)).toBe(value);
    expect(redactSecret({ kind: 'inline', value })).toEqual({ kind: 'inline', value });
    expect(holdsPlaintext({ kind: 'inline', value })).toBe(false);
  });

  it.each(LITERALS)('%j holds a literal', (value) => {
    expect(isReferenceOnly(value)).toBe(false);
    expect(redactSecret(value)).toBe('');
    expect(redactSecret({ kind: 'inline', value })).toEqual({ kind: 'inline', value: '' });
    expect(holdsPlaintext(value)).toBe(true);
  });

  it('fails closed on a value that is not text', () => {
    expect(isLiteralValue(12345)).toBe(true);
    expect(isLiteralValue('')).toBe(false);
    expect(isLiteralValue(undefined)).toBe(false);
  });

  it('stays linear on hostile input', () => {
    const started = performance.now();
    isReferenceOnly(`Bearer ${'{{a}} : '.repeat(20_000)}x`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

/** One credential field of each kind, with `value` in it. */
function everywhere(value: string): Collection {
  const http = (id: string, extra: object) => ({
    id,
    name: id,
    type: 'request',
    request: {
      id,
      name: id,
      type: 'http',
      method: 'GET',
      url: 'https://h.test',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...extra,
    },
  });
  const auths = {
    basic: { username: 'u', password: value },
    apiKey: { key: 'X-Key', value, in: 'header' },
    oauth2: { clientId: 'i', clientSecret: { kind: 'inline', value } },
    digest: { username: 'u', password: value },
    awsSignature: { accessKey: 'a', secretKey: value, region: 'r', service: 's' },
  };
  const oc = {
    opencollection: '1.0.0',
    info: { name: 'c' },
    config: { clientCertificates: [{ domain: 'h', passphrase: value }] },
    items: [
      {
        info: { name: 'future', type: 'future' },
        future: {
          auth: { type: 'bearer', token: value, nested: { clientSecret: value } },
          headers: [{ name: 'Authorization', value }],
        },
      },
      {
        info: { name: 'rsa', type: 'http' },
        http: { auth: { type: 'odd', password: value, privateKey: { type: 'text', value } } },
      },
    ],
  };
  return {
    id: 'c',
    name: 'c',
    auth: { type: 'bearer', bearer: { token: value } },
    variables: [
      { id: 'v', key: 'mine', value, enabled: true, secret: true },
      { id: 'w', key: 'API_TOKEN', value, enabled: true },
    ],
    items: [
      ...Object.entries(auths).map(([block, fields]) =>
        http(block, { auth: { type: block, [block]: fields } })
      ),
      http('rows', {
        headers: [{ id: 'h', key: 'Authorization', value, enabled: true }],
        params: [{ id: 'p', key: 'flagged', value, enabled: true, secret: true }],
        settings: {
          clientCert: { cert: 'PEM', key: value, passphrase: value },
          proxy: { auth: { username: 'u', password: value } },
        },
      }),
      http('stdio', {
        type: 'mcp',
        stdio: { command: 'x', args: [], env: [{ id: 'e', key: 'API_KEY', value, enabled: true }] },
      }),
    ],
    _oc: oc,
  } as unknown as Collection;
}

describe('every redactor of a collection', () => {
  it('keeps a reference as it is, and counts none', () => {
    const collection = everywhere('{{token}}');
    expect(redactCollectionSecrets(collection)).toEqual(collection);
    expect(countCollectionInlineSecrets(collection)).toBe(0);
  });

  it('still blanks a literal in all the same places', () => {
    const collection = everywhere('SECRET-LITERAL');
    expect(JSON.stringify(redactCollectionSecrets(collection))).not.toContain('SECRET-LITERAL');
    expect(countCollectionInlineSecrets(collection)).toBeGreaterThan(15);
  });

  it('covers a Postman sidecar, launch variables and what an agent reads', () => {
    const bag = (value: string) => ({
      auth: { type: 'hawk', hawk: [{ key: 'authKey', value }] },
      variable: [{ key: 'v', type: 'secret', value }],
    });
    expect(redactPostmanBag(bag('{{key}}'))).toEqual(bag('{{key}}'));
    expect(countPostmanBagInlineSecrets(bag('{{key}}'))).toBe(0);
    expect(countPostmanBagInlineSecrets(bag('literal'))).toBe(2);

    const env = [
      { name: 'TOKEN', value: '{{t}}', secretRef: { kind: 'inline', value: '{{t}}' } },
      { name: 'OTHER', secretRef: '{{t}}' },
    ];
    expect(redactOcStdioEnv(env)).toEqual(env);
    expect(redactOcStdioEnv([{ name: 'A', secretRef: { kind: 'inline', value: 'x' } }])).toEqual([
      { name: 'A' },
    ]);

    const auth: AuthConfig = { type: 'bearer', bearer: { token: 'Bearer {{t}}' } };
    expect(redactSecretsDeep({ auth })).toEqual({ auth });
  });
});
