import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { internalToOC } from '../opencollection/from-internal';
import type { OpenCollection } from '../opencollection/schemas';
import { ocToInternal } from '../opencollection/to-internal';
import type { AuthConfig, Collection, CollectionItem, HttpRequest } from '../types';
import { prepareCollectionForSync } from './prepare-collection';

/**
 * Every sync / share channel goes through prepareCollectionForSync (ADR 0047).
 * Property: whatever inline secrets a collection holds, none of them reaches
 * the directory layout, the bundled file or the redacted collection.
 */

const runs = { numRuns: 60 };
// Secrets carry a marker that cannot occur in generated names/URLs, so a
// substring hit can only be a leaked secret.
const secret = fc.stringMatching(/^[A-Za-z0-9]{10,24}$/).map((s) => `SECRETVAL${s}`);
const text = fc.stringMatching(/^[a-z][a-z0-9 ]{0,11}$/);

const auth: fc.Arbitrary<AuthConfig> = fc.oneof(
  secret.map((token) => ({ type: 'bearer' as const, bearer: { token } })),
  fc
    .tuple(text, secret)
    .map(([username, password]) => ({ type: 'basic' as const, basic: { username, password } })),
  secret.map((value) => ({
    type: 'api-key' as const,
    apiKey: { key: 'X-Api-Key', value, in: 'header' as const },
  })),
  fc.tuple(secret, secret).map(([accessToken, refreshToken]) => ({
    type: 'oauth2' as const,
    oauth2: { accessToken, refreshToken },
  })),
  secret.map((token) => ({
    type: 'bearer' as const,
    bearer: { token: { kind: 'inline' as const, value: token } },
  }))
) as fc.Arbitrary<AuthConfig>;

const request: fc.Arbitrary<HttpRequest> = fc.record({
  id: text,
  name: text,
  type: fc.constant('http' as const),
  method: fc.constantFrom('GET', 'POST') as fc.Arbitrary<HttpRequest['method']>,
  url: text.map((p) => `https://api.example.test/${p.replaceAll(' ', '')}`),
  headers: fc.constant([]),
  params: fc.constant([]),
  body: fc.constant({ type: 'none' as const }),
  auth,
});

const item: fc.Arbitrary<CollectionItem> = fc.record({
  id: text,
  name: text,
  type: fc.constant('request' as const),
  request,
}) as fc.Arbitrary<CollectionItem>;

const folder: fc.Arbitrary<CollectionItem> = fc.record({
  id: text,
  name: text,
  type: fc.constant('folder' as const),
  auth,
  items: fc.array(item, { maxLength: 3 }),
}) as fc.Arbitrary<CollectionItem>;

const collection: fc.Arbitrary<Collection> = fc.record({
  id: text,
  name: text,
  auth,
  variables: fc.array(
    fc.record({
      id: text,
      key: fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/),
      value: secret,
      enabled: fc.constant(true),
      secret: fc.constant(true),
    }),
    { maxLength: 3 }
  ),
  items: fc.array(fc.oneof(item, folder), { minLength: 1, maxLength: 4 }),
});

function inlineSecrets(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.startsWith('SECRETVAL')) out.push(value);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) inlineSecrets(child, out);
  }
  return out;
}

describe('prepareCollectionForSync', () => {
  it('never emits an inline secret value in any output form', async () => {
    await fc.assert(
      fc.property(collection, (input) => {
        const secrets = inlineSecrets(input);
        const prepared = prepareCollectionForSync(input);
        const outputs = [
          ...Object.values(prepared.files),
          prepared.bundled,
          JSON.stringify(prepared.collection),
        ];
        for (const output of outputs) {
          for (const value of secrets) expect(output).not.toContain(value);
          expect(output).not.toContain('SECRETVAL');
        }
        expect(prepared.redactedCount).toBeGreaterThan(0);
      }),
      runs
    );
  });

  it('keeps handle references and does not mutate the input', () => {
    const input: Collection = {
      id: 'c',
      name: 'Handles',
      auth: { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h-1', label: 'prod' } } },
      items: [],
    };
    const before = structuredClone(input);
    const prepared = prepareCollectionForSync(input);
    expect(input).toEqual(before);
    expect(prepared.redactedCount).toBe(0);
    expect(prepared.collection.auth).toEqual(input.auth);
    expect(Object.keys(prepared.files)).toMatchInlineSnapshot(`
      [
        "opencollection.yml",
      ]
    `);
  });
});

/**
 * OC-imported collections carry `_oc` passthrough bags. Generators cover the
 * credential-bearing auth slots (bearer, basic, digest, awsv4, oauth1, ntlm,
 * apikey), Authorization / Cookie headers and extra environments. Redaction is
 * slot- and name-based: custom headers, raw bodies, scripts and plain params
 * are not scanned, so they are deliberately not generated with secrets here.
 */
const ocAuth = fc.oneof(
  secret.map((token) => ({ type: 'bearer', token })),
  fc.tuple(text, secret).map(([username, password]) => ({ type: 'basic', username, password })),
  fc.tuple(text, secret).map(([username, password]) => ({ type: 'digest', username, password })),
  fc.tuple(text, secret).map(([username, password]) => ({ type: 'ntlm', username, password })),
  fc.tuple(secret, secret).map(([consumerSecret, accessTokenSecret]) => ({
    type: 'oauth1',
    consumerKey: 'ck',
    consumerSecret,
    accessToken: 'at',
    accessTokenSecret,
  })),
  secret.map((secretAccessKey) => ({
    type: 'awsv4',
    accessKeyId: 'AKID',
    secretAccessKey,
    region: 'us-east-1',
    service: 's3',
  })),
  secret.map((value) => ({ type: 'apikey', key: 'X-Api-Key', value, placement: 'header' }))
);

const ocRequest = fc
  .record({
    name: text,
    auth: ocAuth,
    header: fc.constantFrom('Authorization', 'Cookie'),
    value: secret,
  })
  .map(({ name, auth, header, value }) => ({
    info: { name: name || 'r', type: 'http' },
    http: {
      method: 'GET',
      url: 'https://api.example.test/x',
      headers: [{ name: header, value }],
      auth,
    },
  }));

const ocDocument: fc.Arbitrary<OpenCollection> = fc
  .record({
    name: text,
    auth: ocAuth,
    items: fc.array(ocRequest, { minLength: 1, maxLength: 3 }),
    envSecret: secret,
  })
  .map(
    ({ name, auth, items, envSecret }) =>
      ({
        opencollection: '1.0.0',
        info: { name: name || 'c' },
        request: { auth },
        config: {
          environments: [
            {
              name: 'production',
              variables: [{ name: 'prodToken', value: `ENVONLY${envSecret}` }],
            },
            {
              name: 'staging',
              variables: [{ name: 'stagingHost', value: 'ENVONLYstaging.internal' }],
            },
          ],
        },
        items,
      }) as unknown as OpenCollection
  );

describe('prepareCollectionForSync on OpenCollection imports', () => {
  it('blanks every credential slot and drops non-variable environments', async () => {
    await fc.assert(
      fc.property(ocDocument, (doc) => {
        const input = ocToInternal(doc) as Collection;
        const prepared = prepareCollectionForSync(input);
        const outputs = [...Object.values(prepared.files), prepared.bundled];
        for (const output of outputs) {
          expect(output).not.toContain('SECRETVAL');
          expect(output).not.toContain('ENVONLYstaging');
          expect(output).not.toContain('staging');
        }
        expect(JSON.stringify(prepared.collection)).not.toContain('SECRETVAL');
      }),
      runs
    );
  });

  it('never returns private variables in the prepared collection', () => {
    const input: Collection = {
      id: 'c',
      name: 'Private',
      items: [],
      variables: [
        { key: 'shared', value: 'ok', enabled: true },
        { key: 'mine', value: 'PRIVATEVAL', enabled: true, private: true },
      ],
    } as unknown as Collection;
    const prepared = prepareCollectionForSync(input);
    expect(prepared.collection.variables?.map((v) => v.key)).toEqual(['shared']);
    expect(JSON.stringify(prepared)).not.toContain('PRIVATEVAL');
  });
});

/**
 * Review round 1 widening: credential headers, plain params and URLs (which
 * must survive), private variables, `_oc` bags from an OC round trip, and the
 * returned collection's own `_oc` bag must not carry extra environments.
 */
const widened: fc.Arbitrary<Collection> = fc
  .record({
    name: text,
    auth,
    header: fc.constantFrom('Authorization', 'Cookie', 'Proxy-Authorization'),
    headerSecret: secret,
    param: text,
    privateValue: secret,
  })
  .map(({ name, auth: a, header, headerSecret, param, privateValue }) => {
    const base = {
      id: 'w',
      name: name || 'w',
      auth: a,
      variables: [
        { id: 'pub', key: 'pub', value: 'PUBLICVAL', enabled: true },
        { id: 'priv', key: 'priv', value: privateValue, enabled: true, private: true },
      ],
      items: [
        {
          id: 'r',
          name: 'r',
          type: 'request',
          request: {
            id: 'r',
            name: 'r',
            type: 'http',
            method: 'GET',
            url: `https://api.example.test/PLAINURL/${param.replaceAll(' ', '')}`,
            headers: [{ id: 'h', key: header, value: headerSecret, enabled: true }],
            params: [{ id: 'p', key: 'q', value: 'PLAINPARAM', enabled: true }],
            body: { type: 'none' },
            auth: a,
          },
        },
      ],
    } as unknown as Collection;
    // Round-trip through OpenCollection so the `_oc` bags are populated too.
    const viaOc = ocToInternal(internalToOC(base));
    return { ...base, _oc: (viaOc as { _oc?: unknown })._oc } as Collection;
  });

describe('prepareCollectionForSync widened (review round 1)', () => {
  it('blanks credential headers and private variables, keeps plain params and URLs', async () => {
    await fc.assert(
      fc.property(widened, (input) => {
        const prepared = prepareCollectionForSync(input);
        const outputs = [
          ...Object.values(prepared.files),
          prepared.bundled,
          JSON.stringify(prepared.collection),
        ];
        for (const output of outputs) expect(output).not.toContain('SECRETVAL');
        const files = Object.values(prepared.files).join('\n');
        expect(files).toContain('PLAINPARAM');
        expect(files).toContain('PLAINURL');
        expect(files).toContain('PUBLICVAL');
      }),
      runs
    );
  });

  it('does not return extra environments in the prepared collection', () => {
    const input = ocToInternal({
      opencollection: '1.0.0',
      info: { name: 'E' },
      config: {
        environments: [
          { name: 'default', variables: [{ name: 'a', value: '1' }] },
          { name: 'prod', variables: [{ name: 'p', value: 'ENVONLYPROD' }] },
        ],
      },
      items: [],
    } as unknown as OpenCollection) as Collection;
    expect(JSON.stringify(prepareCollectionForSync(input).collection)).not.toContain('ENVONLYPROD');
  });
});
